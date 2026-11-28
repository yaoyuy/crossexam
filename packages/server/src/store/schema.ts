/**
 * 表结构。
 *
 * 设计上的四个要点：
 *
 * 1. **event 表是只追加的事实来源。** 前端重连、复盘、导出证据链全都读它，
 *    而不是去反推各张业务表。业务表是为了查询方便做的投影，可以重建。
 *
 * 2. **llm_call 表只记指纹与用量，不记提示词正文。** 正文在 fixtures 里，
 *    表里只留 digest，于是「这次演示用了多少钱、有没有联网」可以统计，
 *    而简历内容不会因为这张表多存一份。
 *
 * 3. **主张与追问的编号是「会话内编号」，不是全局编号。** C1、P1 由抽取器
 *    每场重新数起，因此主键必须是 (session_id, id)。第一版把 id 单独做主键，
 *    单场演示永远看不出问题，直到同一个进程里跑第二场会话才撞
 *    UNIQUE constraint failed: claim.id —— 这正是 v2 迁移存在的原因。
 *
 * 4. **追问表不设「一轮一条」的唯一约束。** v2 曾经有
 *    UNIQUE (session_id, claim_id, round, interviewer_id)，本意是防重复，
 *    实际上和编排器允许的「一位面试官一轮问同一条主张两条」直接冲突：
 *    第一问追口径、第二问追条件，产品上完全合理。冲突的后果不是拒绝插入，
 *    而是整场事务在落库时回滚、接口 500。合成卡带里每条主张每轮恰好只有一问，
 *    所以这个缺陷潜伏了很久，直到真模型一次给出两条才炸出来。v3 把该约束换成
 *    普通索引：去重交给提问去重那道闸门（probe.ts 的 seenQuestions），
 *    数据库不再替产品做它没想做的决定。
 *
 * 迁移步骤一律**冻结在自己的时点上**：DDL 是「现在」的结构，DDL_V2 是「v2 当时」
 * 的结构。否则历史库升级时会跳过中间形态，一步到位建出最新表，看着没事，
 * 但下一次改结构就没有可回退的落脚点。
 */

import type { Db } from './db.ts';

export const SCHEMA_VERSION = 12;

/**
 * 会话表的建表语句。表名做成参数是给 v10 迁移用的：
 * 那一版要加列，而 SQLite 的 ALTER TABLE ... RENAME 会把**别人家的外键**一起改写
 * （所有子表的 REFERENCES session 会变成 REFERENCES session_v9），
 * 于是「把老表改名、建新表、搬数据」这个姿势在这张表上行不通——
 * 搬完数据再插一条追问，就报 no such table: main.session_v9。
 * 所以反过来：先建 session_v10、搬数据、删掉老表、再把新表改名成 session。
 */
function sessionTableSql(table: string): string {
  return (
    'CREATE TABLE IF NOT EXISTS ' + table + ' (' +
    '  id TEXT PRIMARY KEY,' +
    '  created_at TEXT NOT NULL,' +
    '  updated_at TEXT NOT NULL,' +
    '  mode TEXT NOT NULL,' +
    '  job_title TEXT NOT NULL,' +
    '  jd_text TEXT NOT NULL,' +
    '  resume_text TEXT NOT NULL,' +
    '  resume_hash TEXT NOT NULL,' +
    '  status TEXT NOT NULL,' +
    '  budget_json TEXT NOT NULL,' +
    "  meta_json TEXT NOT NULL DEFAULT '{}'," +
    // v10：这一场是从哪一场改完再跑出来的。自引用但**不加外键**——
    // 删掉上一版不该把这一版一起带走，历史记录是给人对照用的，不是从属关系。
    '  parent_session_id TEXT' +
    ')'
  );
}

const SESSION_TABLE = sessionTableSql('session');

/** v10 迁移期间的新表名，搬完数据就被改名成 session。 */
const SESSION_TABLE_NEXT = sessionTableSql('session_next');;

const CLAIM_TABLE =
  'CREATE TABLE IF NOT EXISTS claim (' +
  '  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,' +
  '  id TEXT NOT NULL,' +
  '  ordinal INTEGER NOT NULL,' +
  '  text TEXT NOT NULL,' +
  '  category TEXT NOT NULL,' +
  '  weight REAL NOT NULL,' +
  '  quote TEXT NOT NULL,' +
  '  start INTEGER NOT NULL,' +
  '  end INTEGER NOT NULL,' +
  '  exact INTEGER NOT NULL,' +
  '  status TEXT NOT NULL,' +
  '  verdict TEXT,' +
  '  advice_json TEXT,' +
  '  PRIMARY KEY (session_id, id),' +
  '  UNIQUE (session_id, ordinal)' +
  ')';

const CLAIM_INDEX = 'CREATE INDEX IF NOT EXISTS claim_by_session ON claim(session_id, ordinal)';

/**
 * probe 表的建表语句。用参数区分 v2 与 v3 的形态（「一轮一条」的唯一约束在 v3 被去掉），
 * 免得把整张表抄两遍。v7 给这张表补了「第二条锚」五列（requirement_id / jd_*）——
 * 那是加列、不改约束，所以这一个参数仍然只需要区分约束。
 */
function probeTableSql(turnUnique: boolean): string {
  const lines = [
    'CREATE TABLE IF NOT EXISTS probe (',
    '  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,',
    '  id TEXT NOT NULL,',
    '  claim_id TEXT NOT NULL,',
    '  interviewer_id TEXT NOT NULL,',
    '  round INTEGER NOT NULL,',
    '  question TEXT NOT NULL,',
    '  rationale TEXT NOT NULL,',
    '  parent_probe_id TEXT,',
    '  quote TEXT NOT NULL,',
    '  start INTEGER NOT NULL,',
    '  end INTEGER NOT NULL,',
    '  exact INTEGER NOT NULL,',
    '  answer_text TEXT,',
    '  answer_mode TEXT,',
    '  answer_cites_json TEXT,',
    '  verdict TEXT,',
    '  requirement_id TEXT,',
    '  jd_quote TEXT,',
    '  jd_start INTEGER,',
    '  jd_end INTEGER,',
    '  jd_exact INTEGER,',
    '  created_at TEXT NOT NULL,',
    '  PRIMARY KEY (session_id, id),',
  ];
  if (turnUnique) lines.push('  UNIQUE (session_id, claim_id, round, interviewer_id),');
  lines.push('  FOREIGN KEY (session_id, claim_id) REFERENCES claim(session_id, id) ON DELETE CASCADE');
  lines.push(')');
  return lines.join('\n');
}

const PROBE_INDEX = 'CREATE INDEX IF NOT EXISTS probe_by_claim ON probe(session_id, claim_id, round)';

const EVENT_TABLE =
  'CREATE TABLE IF NOT EXISTS event (' +
  '  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,' +
  '  seq INTEGER NOT NULL,' +
  '  kind TEXT NOT NULL,' +
  '  payload_json TEXT NOT NULL,' +
  '  created_at TEXT NOT NULL,' +
  '  PRIMARY KEY (session_id, seq)' +
  ')';

const LLM_CALL_TABLE =
  'CREATE TABLE IF NOT EXISTS llm_call (' +
  '  id TEXT PRIMARY KEY,' +
  '  session_id TEXT,' +
  '  digest TEXT NOT NULL,' +
  '  purpose TEXT NOT NULL,' +
  '  model TEXT NOT NULL,' +
  '  replayed INTEGER NOT NULL,' +
  '  input_tokens INTEGER NOT NULL,' +
  '  output_tokens INTEGER NOT NULL,' +
  '  cache_read_tokens INTEGER NOT NULL,' +
  '  reasoning_tokens INTEGER NOT NULL,' +
  '  elapsed_ms INTEGER NOT NULL,' +
  '  created_at TEXT NOT NULL' +
  ')';

/**
 * 自定义面试官库（v4）。
 *
 * 它是**全局库**而不是会话表：用户配好一位「市场面试官」应该能在下一场继续用。
 * 但契约一旦被某一版会话引用过就冻结在会话里（meta.panel 记 id + version + digest），
 * 所以库里改了名字不会让历史会话的契约对不上账——对不上时报的是「契约指纹不符」，
 * 不是静默按新契约重新解释旧结果。
 */
const INTERVIEWER_TABLE =
  'CREATE TABLE IF NOT EXISTS interviewer (' +
  '  id TEXT PRIMARY KEY,' +
  '  version INTEGER NOT NULL,' +
  '  digest TEXT NOT NULL,' +
  '  source TEXT NOT NULL,' +
  '  domain TEXT NOT NULL,' +
  '  contract_json TEXT NOT NULL,' +
  '  created_at TEXT NOT NULL,' +
  '  updated_at TEXT NOT NULL' +
  ')';

/**
 * 采纳改写（v5）。
 *
 * 这一对表回答的是「用户确认之后，简历到底被改成了什么样」：
 *   - revision 记每一条真正落地的改动（原文区间 + 改前 + 改后），按会话存；
 *   - revised_resume 记改完的全文与指纹，一个会话一行。
 *
 * 为什么要存全文而不是每次重算：改写是确定性的（同样的原文 + 同样的采纳列表
 * 得到逐字节相同的结果），但「用户当初确认的那一版」是一份事实，不该取决于
 * 之后的代码有没有改过 applyRevisions。存下来，导出与展示读的是同一份东西。
 */
const REVISION_TABLE =
  'CREATE TABLE IF NOT EXISTS revision (' +
  '  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,' +
  '  claim_id TEXT NOT NULL,' +
  '  ordinal INTEGER NOT NULL,' +
  '  start INTEGER NOT NULL,' +
  '  end INTEGER NOT NULL,' +
  '  before TEXT NOT NULL,' +
  '  after TEXT NOT NULL,' +
  '  created_at TEXT NOT NULL,' +
  '  PRIMARY KEY (session_id, ordinal)' +
  ')';

/**
 * v5 当时 revision 的形态：主键还是 (session_id, claim_id)。
 *
 * v8 换成 (session_id, ordinal)，因为一条主张现在可能同时落下两条改动：
 * 一条替换型（改写建议）+ 一条插入型（补充说明）。旧主键会让第二条把第一条覆盖掉，
 * 而用户看到的将是「两条都勾了，只改了一处」。迁移必须从**当时**的形态出发，
 * 所以这个形状冻结在这里，不跟着 REVISION_TABLE 走。
 */
const REVISION_TABLE_V5 =
  'CREATE TABLE IF NOT EXISTS revision (' +
  '  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,' +
  '  claim_id TEXT NOT NULL,' +
  '  ordinal INTEGER NOT NULL,' +
  '  start INTEGER NOT NULL,' +
  '  end INTEGER NOT NULL,' +
  '  before TEXT NOT NULL,' +
  '  after TEXT NOT NULL,' +
  '  created_at TEXT NOT NULL,' +
  '  PRIMARY KEY (session_id, claim_id)' +
  ')';

/** 按主张查改写：v8 之后一条主张可以有多条改动，主键不再具备这个查询能力 */
const REVISION_INDEX = 'CREATE INDEX IF NOT EXISTS revision_by_claim ON revision(session_id, claim_id)';

const REVISED_RESUME_TABLE =
  'CREATE TABLE IF NOT EXISTS revised_resume (' +
  '  session_id TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,' +
  '  text TEXT NOT NULL,' +
  '  digest TEXT NOT NULL,' +
  '  accepted_json TEXT NOT NULL,' +
  '  pending_json TEXT NOT NULL,' +
  '  skipped_json TEXT NOT NULL,' +
  '  created_at TEXT NOT NULL,' +
  '  updated_at TEXT NOT NULL' +
  ')';

/**
 * 岗位要求（v6）：这场沙盘到底是照着哪几份 JD 问的。
 *
 * 三张表各回答一件事：
 *   - jd：用户交进来的原文（1–8 份，J1..Jn），进库是为了让报告能引用「要求出自哪一份」；
 *   - requirement：抽出来并跨份合并后的要求清单（R1..Rn），锚点落在它所属的那份 JD 原文上；
 *   - requirement_match：每条要求与简历主张的对照结果（hit / weak / missing）。
 *
 * 为什么不只留在事件里：要求原文与锚点坐标是「我们照着什么问的」这份证据本身，
 * 报告、界面、追问提示词三处都要按它渲染；而三张表的编号都是会话内编号，
 * 所以主键一律带 session_id——与 claim / probe 同一个理由。
 */
const JD_TABLE =
  'CREATE TABLE IF NOT EXISTS jd (' +
  '  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,' +
  '  id TEXT NOT NULL,' +
  '  ordinal INTEGER NOT NULL,' +
  '  title TEXT NOT NULL,' +
  '  text TEXT NOT NULL,' +
  '  PRIMARY KEY (session_id, id)' +
  ')'

const REQUIREMENT_TABLE =
  'CREATE TABLE IF NOT EXISTS requirement (' +
  '  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,' +
  '  id TEXT NOT NULL,' +
  '  ordinal INTEGER NOT NULL,' +
  '  kind TEXT NOT NULL,' +
  '  text TEXT NOT NULL,' +
  '  keywords_json TEXT NOT NULL,' +
  '  jd_id TEXT NOT NULL,' +
  '  sources_json TEXT NOT NULL,' +
  '  quote TEXT NOT NULL,' +
  '  start INTEGER NOT NULL,' +
  '  end INTEGER NOT NULL,' +
  '  exact INTEGER NOT NULL,' +
  '  PRIMARY KEY (session_id, id),' +
  '  FOREIGN KEY (session_id, jd_id) REFERENCES jd(session_id, id) ON DELETE CASCADE' +
  ')'

const REQUIREMENT_MATCH_TABLE =
  'CREATE TABLE IF NOT EXISTS requirement_match (' +
  '  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,' +
  '  requirement_id TEXT NOT NULL,' +
  '  claim_id TEXT,' +
  '  status TEXT NOT NULL,' +
  '  reason TEXT NOT NULL,' +
  '  PRIMARY KEY (session_id, requirement_id),' +
  '  FOREIGN KEY (session_id, requirement_id) REFERENCES requirement(session_id, id) ON DELETE CASCADE' +
  ')'

/**
 * 补充说明（v8）：用户当场补的那句真话。
 *
 * 为什么不存进 revision 表就算了：revision 记的是「原文档某一段被改成了什么」，
 * 而补充说明在原文里**没有对应的那一段**（start === end）。它是用户输入的新事实，
 * 与模型给的改写建议是两种来源，分开存才能回答「这句是人写的还是模型写的」。
 *
 * 不存插入坐标：坐标由该主张的锚点在采纳时现算（insertionPointAfter），
 * 存两份坐标只会给「两份不一致」留机会。
 */
const SUPPLEMENT_TABLE =
  'CREATE TABLE IF NOT EXISTS supplement (' +
  '  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,' +
  '  claim_id TEXT NOT NULL,' +
  '  text TEXT NOT NULL,' +
  '  digest TEXT NOT NULL,' +
  '  created_at TEXT NOT NULL,' +
  '  updated_at TEXT NOT NULL,' +
  '  PRIMARY KEY (session_id, claim_id)' +
  ')';
/**
 * 反问环节：轮到求职者提问时的那几句话。
 *
 * 只加表，不动任何既有列——这是迁移能往前走的唯一姿势（见 migrateV9）。
 * quote/start/end/exact 四个列和别的实体一样：依据所在的原文区间就在这一行里，
 * 刷新页面、翻历史都还能点回去。
 */
const COUNTER_TABLE =
  'CREATE TABLE IF NOT EXISTS counter (' +
  '  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,' +
  '  id TEXT NOT NULL,' +
  '  ordinal INTEGER NOT NULL,' +
  '  text TEXT NOT NULL,' +
  '  kind TEXT NOT NULL,' +
  '  reason TEXT NOT NULL,' +
  '  reply TEXT NOT NULL,' +
  '  source TEXT NOT NULL,' +
  '  jd_id TEXT,' +
  '  quote TEXT NOT NULL,' +
  '  start INTEGER NOT NULL,' +
  '  end INTEGER NOT NULL,' +
  '  exact INTEGER NOT NULL,' +
  '  created_at TEXT NOT NULL,' +
  '  PRIMARY KEY (session_id, id)' +
  ')';

/**
 * 本地收藏夹（v11）：持久化用户收藏的岗位 ID 与面试话术卡片。
 *
 * 采用轻量 KV 表，单行 JSON 载荷（默认 key = 'default'），方便备份导出与幂等覆盖。
 */
const USER_FAVORITES_TABLE =
  'CREATE TABLE IF NOT EXISTS user_favorites (' +
  '  key TEXT PRIMARY KEY,' +
  '  payload TEXT NOT NULL,' +
  '  updated_at TEXT NOT NULL' +
  ')';

/**
 * 通用工作台键值持久化表（v12）：按 (namespace, key) 存放结构化 JSON 状态，
 * 服务于目标公司/岗位看板（workspace/companies）、错题本（workspace/weaknesses）
 * 与用户自定义题库（workspace/custom-bank）等增量扩展模块。
 */
const USER_KV_STORE_TABLE =
  'CREATE TABLE IF NOT EXISTS user_kv_store (' +
  '  namespace TEXT NOT NULL,' +
  '  key TEXT NOT NULL,' +
  '  payload TEXT NOT NULL,' +
  '  updated_at TEXT NOT NULL,' +
  '  PRIMARY KEY (namespace, key)' +
  ')';

const JD_INDEX = 'CREATE INDEX IF NOT EXISTS jd_by_session ON jd(session_id, ordinal)';
const REQUIREMENT_INDEX = 'CREATE INDEX IF NOT EXISTS requirement_by_session ON requirement(session_id, ordinal)';

const LLM_CALL_INDEX_DIGEST = 'CREATE INDEX IF NOT EXISTS llm_call_by_digest ON llm_call(digest)';
const LLM_CALL_INDEX_SESSION = 'CREATE INDEX IF NOT EXISTS llm_call_by_session ON llm_call(session_id, created_at)';

/** 一套完整的建表语句。probeTurnUnique 只在重放历史时点时为 true。 */
function schemaStatements(options: { probeTurnUnique: boolean }): readonly string[] {
  return [
    SESSION_TABLE,
    CLAIM_TABLE,
    CLAIM_INDEX,
    probeTableSql(options.probeTurnUnique),
    PROBE_INDEX,
    EVENT_TABLE,
    LLM_CALL_TABLE,
    LLM_CALL_INDEX_DIGEST,
    LLM_CALL_INDEX_SESSION,
    INTERVIEWER_TABLE,
    REVISION_TABLE,
    REVISION_INDEX,
    REVISED_RESUME_TABLE,
    JD_TABLE,
    JD_INDEX,
    REQUIREMENT_TABLE,
    REQUIREMENT_INDEX,
    REQUIREMENT_MATCH_TABLE,
    SUPPLEMENT_TABLE,
    COUNTER_TABLE,
    USER_FAVORITES_TABLE,
    USER_KV_STORE_TABLE,
  ];
}

/** 当前版本（v3）的结构 */
export const DDL: readonly string[] = schemaStatements({ probeTurnUnique: false });

/** v2 当时的建表语句：probe 上还带着「一轮一条」唯一约束 */
const DDL_V2: readonly string[] = schemaStatements({ probeTurnUnique: true });

/** 主张表从 v1 起列就没变过，迁移时按原列名搬运，别指望 DDL 能自动改主键。 */
const CLAIM_V1_COLUMNS =
  'id, session_id, ordinal, text, category, weight, quote, start, end, exact, status, verdict, advice_json';
/**
 * v1/v2 的 probe 列清单。v3 新增的 answer_cites_json 不在里面——迁移时它保持 NULL，
 * 老库里本来就没人存过援引原文，编不出来。
 */
const PROBE_COLUMNS =
  'id, session_id, claim_id, interviewer_id, round, question, rationale, parent_probe_id, quote, start, end, exact, answer_text, answer_mode, verdict, created_at';

/**
 * 重建表时的统一姿势：SQLite 改不了主键也删不掉约束，只能建新表搬数据。
 *
 * 外键检查必须先关掉——重建期间老表已被改名，引用会短暂悬空。pragma 在事务内
 * 无效，因此「关外键、开事务、搬数据、提交、再开外键」的顺序不能换。
 */
function rebuild(db: Db, body: () => void, version: number): void {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    body();
    db.exec('PRAGMA user_version = ' + String(version));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

/**
 * v1 → v2：把主张与追问的主键从「全局 id」改成「会话内 id」。
 *
 * 这里刻意用 DDL_V2 而不是 DDL：v1 升上来必须先落到 v2 的形态，再交给 v3
 * 去掉唯一约束。用当前 DDL 会一步建成 v3 表却把版本号写成 2，之后 v3 的迁移
 * 就会对一张已经是 v3 的表再做一次无谓的重建。
 */
function migrateV2(db: Db): void {
  rebuild(
    db,
    () => {
      db.exec('DROP INDEX IF EXISTS claim_by_session');
      db.exec('DROP INDEX IF EXISTS probe_by_claim');
      db.exec('ALTER TABLE claim RENAME TO claim_v1');
      db.exec('ALTER TABLE probe RENAME TO probe_v1');
      for (const statement of DDL_V2) db.exec(statement);
      db.exec('INSERT INTO claim (' + CLAIM_V1_COLUMNS + ') SELECT ' + CLAIM_V1_COLUMNS + ' FROM claim_v1');
      db.exec('INSERT INTO probe (' + PROBE_COLUMNS + ') SELECT ' + PROBE_COLUMNS + ' FROM probe_v1');
      db.exec('DROP TABLE probe_v1');
      db.exec('DROP TABLE claim_v1');
    },
    2,
  );
}

/**
 * v2 → v3：去掉 probe 上「一轮一条」的唯一约束。
 *
 * 只重建 probe 一张表；claim 与 event 一个字都不动，因此这场迁移的风险面很小。
 * 老库里已经落下的追问一条不丢，靠的是同名列整表搬运。
 */
function migrateV3(db: Db): void {
  rebuild(
    db,
    () => {
      db.exec('DROP INDEX IF EXISTS probe_by_claim');
      db.exec('ALTER TABLE probe RENAME TO probe_v2');
      db.exec(probeTableSql(false));
      db.exec(PROBE_INDEX);
      db.exec('INSERT INTO probe (' + PROBE_COLUMNS + ') SELECT ' + PROBE_COLUMNS + ' FROM probe_v2');
      db.exec('DROP TABLE probe_v2');
    },
    3,
  );
}

/**
 * v3 → v4：新增自定义面试官库。
 *
 * 只加一张新表，不动任何既有列——这是最便宜的一种迁移，也是最容易做对的一种。
 * 老库升上来以后，历史会话的阵容仍然只存在于 meta_json 里，读得出来。
 */
function migrateV4(db: Db): void {
  rebuild(
    db,
    () => {
      db.exec(INTERVIEWER_TABLE);
    },
    4,
  );
}

/**
 * v4 → v5：新增「采纳改写」的两张表。
 *
 * 同样是只加新表、不动既有列。老库升上来以后，历史会话没有 revised_resume 行，
 * 读侧一律按「还没改过」处理，不会因为缺一行就报错。
 */
function migrateV5(db: Db): void {
  rebuild(
    db,
    () => {
      db.exec(REVISION_TABLE_V5);
      db.exec(REVISED_RESUME_TABLE);
    },
    5,
  );
}

/**
 * v5 → v6：新增岗位要求的三张表。
 *
 * 同样只加新表、不动既有列。纯简历场次（没上传 JD）在 jd 表里一行都没有，
 * 读侧按空数组处理即可——「这场没有 JD」是一个正常状态，不是缺数据。
 */
function migrateV6(db: Db): void {
  rebuild(
    db,
    () => {
      db.exec(JD_TABLE);
      db.exec(JD_INDEX);
      db.exec(REQUIREMENT_TABLE);
      db.exec(REQUIREMENT_INDEX);
      db.exec(REQUIREMENT_MATCH_TABLE);
    },
    6,
  );
}

/**
 * v6 → v7：追问表补上「第二条锚」（岗位要求原文）。
 *
 * 双锚点是这个功能的证据本身：报告与历史会话都要能回答「这条追问是照着哪条岗位要求问的」。
 * 只把它留在事件流里不够——重开一场历史会话读的是业务表，事件流是给重连与复现用的，
 * 两处都得有。（这是自审时才发现的：写测试要断言双锚点，才发现它根本没落库。）
 * 老库里的追问一律 jd_* 全 NULL，语义正好是「这条追问只锚了简历」。
 */
const PROBE_COLUMNS_V6 =
  'id, session_id, claim_id, interviewer_id, round, question, rationale, parent_probe_id, quote, start, end, exact, answer_text, answer_mode, answer_cites_json, verdict, created_at';

function migrateV7(db: Db): void {
  rebuild(
    db,
    () => {
      db.exec('DROP INDEX IF EXISTS probe_by_claim');
      db.exec('ALTER TABLE probe RENAME TO probe_v6');
      db.exec(probeTableSql(false));
      db.exec(PROBE_INDEX);
      db.exec('INSERT INTO probe (' + PROBE_COLUMNS_V6 + ') SELECT ' + PROBE_COLUMNS_V6 + ' FROM probe_v6');
      db.exec('DROP TABLE probe_v6');
    },
    7,
  );
}

/**
 * v7 → v8：补充说明落库，并让一条主张能落下两条改动。
 *
 * 两件事一起做，因为它们本来是一件事的两面：
 *   - 新增 supplement 表：用户当场补的那句真话（简历上没有原句可改，只能新增一行）；
 *   - 重建 revision 表：主键从 (session_id, claim_id) 换成 (session_id, ordinal)，
 *     否则同一条主张的「替换 + 插入」两条改动会在落库时互相覆盖。
 *
 * 老库里既有的改写一条都不丢：列没变，只是主键换了。
 */
function migrateV8(db: Db): void {
  rebuild(
    db,
    () => {
      db.exec('ALTER TABLE revision RENAME TO revision_v5');
      db.exec(REVISION_TABLE);
      db.exec(REVISION_INDEX);
      db.exec(
        'INSERT INTO revision (session_id, claim_id, ordinal, start, end, before, after, created_at)' +
          ' SELECT session_id, claim_id, ordinal, start, end, before, after, created_at FROM revision_v5',
      );
      db.exec('DROP TABLE revision_v5');
      db.exec(SUPPLEMENT_TABLE);
    },
    8,
  );
}

/**
 * v9：新增反问表。
 *
 * 只加表、不重建——反问是纯新增的产物，老库里没有它对应的任何数据，
 * 所以这一次迁移没有「搬数据」这一步，失败面也就只有建表这一件事。
 */
function migrateV9(db: Db): void {
  rebuild(db, () => db.exec(COUNTER_TABLE), 9);
}

/**
 * v9 → v10：会话记下自己是从哪一场改完再跑出来的。
 *
 * 「改完再跑一遍」不需要新机制，但它得知道跟谁比。链是**显式**的：
 * 用户点那个按钮时把上一场 id 带过来，建档时写进这一列。
 * 刻意不按简历相似度自动认亲——改过之后的简历本来就不一样了，
 * 自动认亲会认错，而错认出来的「比上次」比没有对比更糟。
 *
 * 老库里这一列全是 NULL，语义正好是「这一场是第一版」。
 */
function migrateV10(db: Db): void {
  rebuild(
    db,
    () => {
      db.exec(SESSION_TABLE_NEXT);
      db.exec(
        'INSERT INTO session_next (id, created_at, updated_at, mode, job_title, jd_text, resume_text, resume_hash, status, budget_json, meta_json)' +
          ' SELECT id, created_at, updated_at, mode, job_title, jd_text, resume_text, resume_hash, status, budget_json, meta_json FROM session',
      );
      db.exec('DROP TABLE session');
      db.exec('ALTER TABLE session_next RENAME TO session');
    },
    10,
  );
}

/**
 * v10 → v11：新增轻量级用户收藏夹表 user_favorites。
 */
function migrateV11(db: Db): void {
  rebuild(db, () => db.exec(USER_FAVORITES_TABLE), 11);
}

/**
 * v11 → v12：新增通用键值持久化表 user_kv_store。
 */
function migrateV12(db: Db): void {
  rebuild(db, () => db.exec(USER_KV_STORE_TABLE), 12);
}

/** 版本号 → 升级动作。只写「从上一版升上来」的那一步，不写全量建表。 */
const MIGRATIONS: Record<number, (db: Db) => void> = {
  2: migrateV2,
  3: migrateV3,
  4: migrateV4,
  5: migrateV5,
  6: migrateV6,
  7: migrateV7,
  8: migrateV8,
  9: migrateV9,
  10: migrateV10,
  11: migrateV11,
  12: migrateV12,
};

export class SchemaVersionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SchemaVersionError';
  }
}

function readVersion(db: Db): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
  return row?.user_version ?? 0;
}

/**
 * 建表 / 校验版本。
 * 库比代码新时直接拒绝启动：宁可起不来，也不要让新版本写过的数据
 * 被旧代码按老结构解读，那会静默损坏证据链。
 */
export function migrate(db: Db): number {
  const current = readVersion(db);

  if (current > SCHEMA_VERSION) {
    throw new SchemaVersionError(
      '数据库结构版本是 v' + String(current) + '，高于本代码支持的 v' + String(SCHEMA_VERSION) + '；请更新代码，不要用旧代码写新库。',
    );
  }
  if (current === SCHEMA_VERSION) return current;

  if (current === 0) {
    db.exec('BEGIN');
    try {
      for (const statement of DDL) db.exec(statement);
      db.exec('PRAGMA user_version = ' + String(SCHEMA_VERSION));
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return SCHEMA_VERSION;
  }

  for (let version = current + 1; version <= SCHEMA_VERSION; version += 1) {
    const step = MIGRATIONS[version];
    if (step === undefined) {
      throw new SchemaVersionError('缺少从 v' + String(version - 1) + ' 到 v' + String(version) + ' 的迁移步骤。');
    }
    step(db);
  }
  return SCHEMA_VERSION;
}