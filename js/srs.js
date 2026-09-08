/* =====================================================================
 * srs.js  —  学習スケジューリングと習熟度の算出（純粋ロジック）
 * ---------------------------------------------------------------------
 * 採用した学習理論と、それを実装のどこに落としたか
 *
 * 1) 検索練習効果（testing effect / retrieval practice）
 *    Roediger & Karpicke。読み返すより「思い出す」ほうが定着する。
 *    -> 解説を読ませる前に問題を出す構成。UI 側で「演習」を既定にしている。
 *
 * 2) 分散学習（spacing effect）
 *    Ebbinghaus, Cepeda ら。復習間隔を空けるほど長期保持が伸びる。
 *    -> ライトナー箱方式。正解するたび次回までの間隔を延ばす（BOX_DAYS）。
 *
 * 3) 交互練習（interleaving）
 *    Rohrer & Taylor。同一分野を固めて解くより混ぜたほうが転移する。
 *    -> buildSession() が分野を巡回させながら出題順を組む。
 *
 * 4) メタ認知的較正（metacognitive calibration / JOL）
 *    自信と正誤のズレを可視化する。消防のような安全領域では
 *    「自信をもって間違えている」状態が最も危険なため、
 *    -> 解答時に自信を申告させ、calibration() で 2x2 に分類する。
 *       confident_wrong を最優先の復習対象として扱う。
 *
 * 5) 望ましい困難（desirable difficulties）
 *    Bjork。簡単すぎる反復は定着しない。
 *    -> 「自信なしで正解」は箱3までしか進めず、長い間隔に到達するには
 *       自信をもった正解が必要（gradeItem 内）。
 *
 * 6) 認知負荷理論（Sweller）
 *    -> 1問1論点に限定し、解説は必ず問題と同じ画面に置く（分割注意の回避）。
 * ===================================================================== */

/** ライトナー箱ごとの次回復習までの日数 */
export const BOX_DAYS = [0, 1, 3, 7, 16, 35];
export const MAX_BOX = BOX_DAYS.length - 1;

/** 「自信なしで正解」で到達できる上限の箱（望ましい困難の担保） */
export const UNSURE_BOX_CAP = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

export function initProgress() {
  return { items: {}, sessions: 0, lastStudied: null };
}

export function itemState(progress, id) {
  return progress.items[id] || {
    box: 0,
    due: 0,          // 次回出題の予定時刻（epoch ms）。0 は未学習
    seen: 0,
    correct: 0,
    streak: 0,
    lastConfident: null,
    lastCorrect: null,
    confidentWrong: 0   // 「自信あり・不正解」の累計。危険な思い込みの指標
  };
}

/**
 * 1問の解答を採点し、次回の出題予定を決める。
 * @param {object} progress 学習状況（破壊しない）
 * @param {string} id 問題ID
 * @param {boolean} correct 正誤
 * @param {boolean} confident 自信の申告
 * @param {number} now 現在時刻（epoch ms）
 * @returns {{progress:object, state:object, category:string}}
 */
export function gradeItem(progress, id, correct, confident, now = Date.now()) {
  const prev = itemState(progress, id);
  const s = { ...prev };

  s.seen += 1;
  s.lastConfident = confident;
  s.lastCorrect = correct;

  if (correct) {
    s.correct += 1;
    s.streak += 1;
    const next = Math.min(s.box + 1, MAX_BOX);
    // 自信なしの正解は長い間隔まで進めない（望ましい困難）
    s.box = confident ? next : Math.min(next, UNSURE_BOX_CAP);
  } else {
    s.streak = 0;
    // 自信あり・不正解は思い込みの可能性が高いので箱0へ戻し、印を残す
    if (confident) s.confidentWrong += 1;
    s.box = 0;
  }

  s.due = now + BOX_DAYS[s.box] * DAY_MS;

  return {
    progress: { ...progress, items: { ...progress.items, [id]: s }, lastStudied: now },
    state: s,
    category: categorize(correct, confident)
  };
}

export function categorize(correct, confident) {
  if (correct && confident) return "confident_correct";
  if (correct && !confident) return "unsure_correct";
  if (!correct && confident) return "confident_wrong";
  return "unsure_wrong";
}

export const CATEGORY_META = {
  confident_correct: { label: "確かな知識",       tone: "ok",     note: "自信どおり正解。定着しています。" },
  unsure_correct:    { label: "まだ不確か",       tone: "info",   note: "正解しましたが自信がありません。もう一度出題されます。" },
  confident_wrong:   { label: "危険な思い込み",   tone: "danger", note: "自信をもって誤答しました。現場で最も危険な状態です。優先的に復習します。" },
  unsure_wrong:      { label: "未学習",           tone: "warn",   note: "まだ身についていません。解説を読んでから再挑戦してください。" }
};

/** その時点で復習期限が来ている問題（未学習を含む） */
export function dueItems(items, progress, now = Date.now()) {
  return items.filter((it) => {
    const s = progress.items[it.id];
    if (!s) return true;             // 未学習は常に対象
    return s.due <= now;
  });
}

/**
 * 出題順を組む。
 *  - 「自信あり・不正解」を最優先
 *  - 未学習を次点
 *  - 残りは期限が古い順
 *  - そのうえで分野を巡回させて交互練習にする
 */
export function buildSession(items, progress, size = 10, now = Date.now()) {
  const due = dueItems(items, progress, now);

  const rank = (it) => {
    const s = progress.items[it.id];
    if (s && s.confidentWrong > 0 && s.box === 0) return 0;  // 思い込みの是正が最優先
    if (!s) return 1;                                        // 未学習
    return 2;                                                // 通常の復習
  };

  const sorted = due.slice().sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    const sa = progress.items[a.id], sb = progress.items[b.id];
    return (sa ? sa.due : 0) - (sb ? sb.due : 0);
  });

  // 分野ごとの待ち行列を作り、順番に取り出して交互練習にする
  const queues = new Map();
  for (const it of sorted) {
    if (!queues.has(it.domain)) queues.set(it.domain, []);
    queues.get(it.domain).push(it);
  }

  const out = [];
  while (out.length < size) {
    let took = false;
    for (const q of queues.values()) {
      if (!q.length) continue;
      out.push(q.shift());
      took = true;
      if (out.length >= size) break;
    }
    if (!took) break;   // すべての待ち行列が空
  }
  return out;
}

/** 自信×正誤の 2x2 集計（直近の解答状態で数える） */
export function calibration(progress) {
  const c = { confident_correct: 0, unsure_correct: 0, confident_wrong: 0, unsure_wrong: 0 };
  for (const s of Object.values(progress.items)) {
    if (s.lastCorrect === null || s.lastCorrect === undefined) continue;
    c[categorize(s.lastCorrect, s.lastConfident)] += 1;
  }
  return c;
}

/**
 * 分野ごとの習熟度。
 * 箱の進み具合を 0〜1 に正規化した平均で表す（未学習は 0）。
 */
export function domainMastery(items, progress) {
  const acc = new Map();
  for (const it of items) {
    if (!acc.has(it.domain)) acc.set(it.domain, { total: 0, sum: 0, learned: 0, risky: 0 });
    const a = acc.get(it.domain);
    const s = progress.items[it.id];
    a.total += 1;
    if (s) {
      a.sum += s.box / MAX_BOX;
      if (s.seen > 0) a.learned += 1;
      if (s.confidentWrong > 0 && s.box === 0) a.risky += 1;
    }
  }
  const out = {};
  for (const [k, a] of acc) {
    out[k] = {
      total: a.total,
      learned: a.learned,
      risky: a.risky,
      mastery: a.total ? a.sum / a.total : 0
    };
  }
  return out;
}

/** 全体の要約 */
export function summary(items, progress, now = Date.now()) {
  const m = domainMastery(items, progress);
  const domains = Object.values(m);
  const total = items.length;
  const learned = domains.reduce((s, d) => s + d.learned, 0);
  const risky = domains.reduce((s, d) => s + d.risky, 0);
  const mastery = total
    ? domains.reduce((s, d) => s + d.mastery * d.total, 0) / total
    : 0;
  return {
    total,
    learned,
    risky,
    mastery,
    dueCount: dueItems(items, progress, now).length
  };
}

/** 数値解答の判定（相対許容誤差） */
export function numericCorrect(answer, expected, tolerance = 0.05) {
  const a = Number(answer);
  if (!Number.isFinite(a)) return false;
  if (expected === 0) return Math.abs(a) <= tolerance;
  return Math.abs(a - expected) / Math.abs(expected) <= tolerance;
}
