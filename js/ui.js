/* =====================================================================
 * ui.js  —  画面描画とイベント処理
 * ---------------------------------------------------------------------
 * 方針
 *   - 状態(state)を一箇所で持ち、変更のたびに該当パネルを再描画する
 *   - テキスト入力は change（フォーカスを外したとき）で反映するため、
 *     入力途中に再描画されてフォーカスが飛ぶことがない
 *   - ボタン・ステッパー・トグルは click/change で即時反映
 * ===================================================================== */

import {
  COEFF_PRESETS, HOSE_DIAMETERS, HYDRANT_DIAMETERS, DEFAULT_HYDRANT_DIAMETER,
  DEFAULT_MIX_RATES, K_TO_MPA_PER_HOSE
} from "./config.js";
import * as calc from "./calc.js";
import * as store from "./store.js";
import * as products from "./products.js";
import {
  COMPOUND_SYMPTOMS, PRESSURE_SYMPTOMS, VACUUM_REFERENCE,
  ENTRIES as TROUBLE_ENTRIES
} from "./troubleshoot.js";
import { DOMAINS, LESSONS, ITEMS, findLesson } from "./learn.js";
import * as srs from "./srs.js";

/* ---------------------------------------------------------------------
 * 状態
 * ------------------------------------------------------------------- */

let settings;
let state;

function newLine(n) {
  return {
    id: `line-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: `第${n}線`,
    presetId: "",
    nozzleType: "straight",
    nozzleDiameter: 21,
    tipPressureOverride: "",
    flowMode: "auto",
    flowManual: "",
    flowStepLpm: 0,      // ガンタイプの流量調整で選択中の段階 [L/min]
    segments: [{ diameter: 65, count: 3 }],
    elevation: 0,
    open: true,
    foam: {
      enabled: false,
      mixRate: 3,
      proportioner: "line_035",
      dPOverride: "",
      durationMin: 10,
      stockL: 0,
      agentLabel: ""
    }
  };
}

function defaultState() {
  return {
    activeTab: "panel-discharge",
    lines: [newLine(1)],
    source: {
      sourceType: "hydrant",
      volumeM3: 40,
      unlimited: false,
      hydrantDiameter: DEFAULT_HYDRANT_DIAMETER,
      hydrantPressure: 0.30,
      distanceM: 100,
      relayDiameter: 65,
      relayCount: 5,
      relayAuto: true,
      flowLpm: 500,
      requiredInletPressure: 0.15,
      elevationM: 0
    },
    multi: {
      supply: { capacityLpm: 2000, volumeM3: 40, unlimitedVolume: false },
      teams: []
    },
    // 診断タブの絞り込み（"" は指定なし）
    trouble: { compound: "", pressure: "" }
  };
}

/* ---------------------------------------------------------------------
 * 小道具
 * ------------------------------------------------------------------- */

const $ = (sel) => document.querySelector(sel);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const f = calc.fmt;

/** 数値パスで state を読む: "lines.0.segments.1.count" */
function getPath(path) {
  return path.split(".").reduce((o, k) => (o == null ? o : o[k]), state);
}

function setPath(path, value) {
  const keys = path.split(".");
  const last = keys.pop();
  const target = keys.reduce((o, k) => o[k], state);
  target[last] = value;
}

function stepper(path, { step = 1, min = 0, max = 999, unit = "", digits = 0 } = {}) {
  const v = Number(getPath(path)) || 0;
  return `
    <div class="stepper" data-stepper="${esc(path)}" data-step="${step}"
         data-min="${min}" data-max="${max}" data-digits="${digits}">
      <button type="button" data-delta="-1" aria-label="減らす">−</button>
      <div class="readout">${v.toFixed(digits)}<span class="unit">${esc(unit)}</span></div>
      <button type="button" data-delta="1" aria-label="増やす">＋</button>
    </div>`;
}

function choices(path, options) {
  const cur = String(getPath(path));
  return `<div class="choices" data-choice="${esc(path)}">` +
    options.map((o) =>
      `<button type="button" class="choice" data-value="${esc(o.value)}"
        aria-pressed="${String(o.value) === cur}">${esc(o.label)}</button>`).join("") +
    `</div>`;
}

function toggle(path, label) {
  const on = !!getPath(path);
  return `
    <div class="toggle-row">
      <span class="field-label" style="margin:0">${esc(label)}</span>
      <label class="switch">
        <input type="checkbox" data-toggle="${esc(path)}" ${on ? "checked" : ""}>
        <span class="track"></span>
      </label>
    </div>`;
}

/** 設定オブジェクト側の真偽値を切り替えるトグル */
function toggleSetting(path, label, checked) {
  return `
    <div class="toggle-row">
      <span class="field-label" style="margin:0">${esc(label)}</span>
      <label class="switch">
        <input type="checkbox" data-setting-bool="${esc(path)}" ${checked ? "checked" : ""}>
        <span class="track"></span>
      </label>
    </div>`;
}

function numInput(path, { unit = "", stepAttr = "any", placeholder = "" } = {}) {
  const v = getPath(path);
  return `
    <div class="row">
      <input class="grow" type="number" inputmode="decimal" step="${stepAttr}"
             data-input="${esc(path)}" value="${v === null || v === undefined ? "" : esc(v)}"
             placeholder="${esc(placeholder)}">
      ${unit ? `<span class="muted small">${esc(unit)}</span>` : ""}
    </div>`;
}

function textInput(path, placeholder = "") {
  return `<input type="text" data-input="${esc(path)}"
            value="${esc(getPath(path) ?? "")}" placeholder="${esc(placeholder)}">`;
}

function persist() {
  store.setInputs(state);
}

/* =====================================================================
 * 描画：全体
 * ===================================================================== */

export function renderAll() {
  renderCoeffWarning();
  renderLines();
  renderDischargeResult();
  renderSourceForm();
  renderSourceResult();
  renderSupplyForm();
  renderTeams();
  renderMultiResult();
  renderTrouble();
  renderLearn();
  renderSettings();
  renderResultBar();
}

/**
 * 入力フォームを作り直さずに、算出結果だけを描き直す。
 * ステッパー連打時にDOMが差し替わってタップが取りこぼされるのを防ぐ。
 */
function renderResultsOnly() {
  renderCoeffWarning();
  renderDischargeResult();
  renderSourceResult();
  renderMultiResult();
  renderResultBar();
}

/* ---------- 上部固定バー ---------- */

function renderResultBar() {
  const bar = $("#resultBar");
  const label = $("#resultLabel");
  const value = $("#resultValue");
  const sub = $("#resultSub");
  const unit = value.nextElementSibling;   // <span class="unit">

  if (state.activeTab === "panel-source") {
    unit.textContent = "MPa";
    const r = calc.calcWaterSource(state.source, settings);
    label.textContent = r.isHydrant ? "中継先で得られる圧力（到達可能圧力）" : "中継送水に必要な圧力";
    const v = r.isHydrant ? r.reachablePressure : r.requiredRelayPressure;
    value.textContent = f(v, 2);
    sub.textContent = r.isHydrant
      ? `${r.sourceLabel}｜元圧 ${f(r.hydrantPressure, 2)} MPa − 摩擦損失 ${f(r.friction.total, 3)} MPa`
      : `${r.sourceLabel}｜流量 ${f(r.flowLpm, 0)} L/min・中継距離 ${f(state.source.distanceM, 0)} m`;
    bar.style.borderBottomColor = (r.isHydrant && r.shortfall > 0)
      ? "var(--danger)" : "var(--accent)";
    return;
  }

  if (state.activeTab === "panel-multi") {
    unit.textContent = "L/min";
    const r = calc.calcMultiTeam(state.multi.teams, state.multi.supply);
    label.textContent = "合計必要流量";
    value.textContent = f(r.totalDemand, 0);
    sub.textContent = r.capacity > 0
      ? `供給可能 ${f(r.capacity, 0)} L/min｜${r.overCapacity ? "超過しています" : `余裕 ${f(r.surplus, 0)} L/min`}`
      : `参加 ${r.teams.length} 隊`;
    bar.style.borderBottomColor = r.overCapacity ? "var(--danger)" : "var(--accent)";
    return;
  }

  // 既定：放水側（設定タブでも送水圧力を出しておく）
  unit.textContent = "MPa";
  const r = calc.calcDischarge(state.lines, settings);
  label.textContent = "必要送水圧力（ポンプ吐出）";
  if (!r.governing) {
    value.textContent = "—";
    sub.textContent = "放水線を追加してください";
    return;
  }
  value.textContent = f(r.requiredPumpPressure, 2);
  const g = r.governing;
  sub.textContent = `基準系統：${g.name}｜総放水量 ${f(r.totalFlow, 0)} L/min`
    + (g.foam ? "（泡使用時の圧力）" : "");
  bar.style.borderBottomColor = "var(--accent)";
}

/* ---------- 係数の注意表示 ---------- */

function renderCoeffWarning() {
  const box = $("#coeffWarning");
  const preset = COEFF_PRESETS[settings.coeffSet];
  let html = "";

  if (preset && preset.unsafe) {
    html += `<div class="notice danger">
      <strong>危険：過小評価される係数セットを使用中です。</strong><br>
      「${esc(preset.label)}」は本アプリの計算式に対して摩擦損失が
      およそ 1/18 になります。所属の基準がこの値系であることを
      確認できない場合は、設定画面で別のセットに切り替えてください。
    </div>`;
  }

  if (settings.usingFactoryCoefficients) {
    html += `<div class="notice warn">
      <strong>初期値使用中：現場基準値に要調整</strong><br>
      摩擦損失係数・ノズル先端圧力・反動力係数・人員目安はいずれも
      公開情報から組み立てた参考値です。運用前に設定画面で
      所属の正式基準値へ差し替えてください。
    </div>`;
  }

  box.innerHTML = html;
}

/* =====================================================================
 * 機能要件A：放水線の入力UI
 * ===================================================================== */

function renderLines() {
  const host = $("#lineList");
  const results = state.lines.map((l) => calc.calcLine(l, settings));
  const governingId = results.length
    ? results.reduce((a, b) => (b.effectivePumpPressure > a.effectivePumpPressure ? b : a)).id
    : null;

  host.innerHTML = state.lines.map((line, i) => {
    const r = results[i];
    return `
    <div class="item">
      <header data-action="toggleLine" data-index="${i}">
        <span class="title">${esc(line.name)}</span>
        ${line.id === governingId && state.lines.length > 1
          ? `<span class="badge governing">基準</span>` : ""}
        <span class="num">${f(r.effectivePumpPressure, 2)} MPa</span>
        <span class="muted">${line.open ? "▴" : "▾"}</span>
      </header>
      ${line.open ? `<div class="body">${renderLineBody(line, i, r)}</div>` : ""}
    </div>`;
  }).join("");
}

function renderLineBody(line, i, r) {
  const p = `lines.${i}`;
  const nozzleList = products.listNozzles();
  const favs = store.getFavorites();

  const nozzleOptions = [`<option value="">— 手動入力 —</option>`]
    .concat(nozzleList.map((n) => {
      const star = favs.includes(n.id) ? "★ " : "";
      const mfr = products.manufacturerName(n.mfr);
      return `<option value="${esc(n.id)}" ${line.presetId === n.id ? "selected" : ""}>
        ${esc(star + mfr)}／${esc(n.name)}${n.model ? ` ${esc(n.model)}` : ""}
      </option>`;
    })).join("");

  const selected = line.presetId ? products.findNozzle(line.presetId) : null;

  return `
    <div class="field">
      <label>放水線名</label>
      ${textInput(`${p}.name`, "第1線")}
    </div>

    <div class="field">
      <label>ノズル：プリセットから選択</label>
      <select data-input="${p}.presetId" data-action="applyPreset" data-index="${i}">
        ${nozzleOptions}
      </select>
      ${selected ? renderPresetInfo(selected, i) : `<p class="hint">プリセットを選ぶと口径・定格圧力・種別が自動反映されます。</p>`}
    </div>

    <div class="field">
      <label>ノズル種別</label>
      ${choices(`${p}.nozzleType`, Object.entries(settings.nozzleTypes)
        .map(([k, v]) => ({ value: k, label: v.label })))}
    </div>

    <div class="field">
      <label>ノズル口径</label>
      ${choices(`${p}.nozzleDiameter`, [13, 17, 19, 21, 23, 25].map((d) => ({ value: d, label: `${d}mm` })))}
      <div class="mt">${stepper(`${p}.nozzleDiameter`, { step: 1, min: 3, max: 60, unit: "mm" })}</div>
      ${settings.nozzleTypes[line.nozzleType]?.reactionMode === "flow"
        ? `<p class="hint">この種別は流量調整でオリフィス面積が変わるため、
             <strong>口径は反動力の計算に使用しません</strong>（流量から算出します）。
             放水量を「口径から算出」にした場合のみ使われます。</p>`
        : ""}
    </div>

    <div class="field">
      <label>ノズル先端圧力</label>
      ${stepper(`${p}.tipPressureOverride`, { step: 0.05, min: 0, max: 3, unit: "MPa", digits: 2 })}
      <p class="hint">
        0 のままにすると種別の既定値
        <strong>${f(settings.nozzleTypes[line.nozzleType]?.tipPressure, 2)} MPa</strong> を使用します。
        現在の適用値：<strong>${f(r.tipPressure, 2)} MPa</strong>
        ${r.tipPressureIsOverride ? "（手動上書き中）" : ""}
      </p>
    </div>

    ${renderFlowField(line, i, r, selected)}

    <div class="field">
      <label>ホース構成（区間ごとに口径と本数を指定）</label>
      ${line.segments.map((seg, si) => `
        <div class="card" style="margin-bottom:8px;background:var(--bg)">
          <div class="row" style="justify-content:space-between">
            <span class="field-label" style="margin:0">区間 ${si + 1}</span>
            ${line.segments.length > 1
              ? `<button class="btn ghost danger" style="min-height:36px;padding:4px 10px"
                   data-action="removeSegment" data-index="${i}" data-sub="${si}">削除</button>` : ""}
          </div>
          ${choices(`${p}.segments.${si}.diameter`,
            HOSE_DIAMETERS.map((d) => ({ value: d, label: `${d}mm` })))}
          <div class="mt">${stepper(`${p}.segments.${si}.count`, { step: 1, min: 0, max: 60, unit: "本" })}</div>
          <p class="hint">${f(seg.count * settings.hoseLength, 0)} m（1本 ${settings.hoseLength}m）</p>
        </div>`).join("")}
      <button class="btn ghost block" data-action="addSegment" data-index="${i}">＋ 区間を追加（口径が変わる場合）</button>
    </div>

    <div class="field">
      <label>高低差（上りが＋・下りが−）</label>
      ${stepper(`${p}.elevation`, { step: 1, min: -200, max: 200, unit: "m" })}
      <p class="hint">補正圧力 ${f(r.elevationPressure, 3)} MPa（10m あたり約 0.098 MPa）</p>
    </div>

    <div class="sep"></div>

    ${toggle(`${p}.foam.enabled`, "泡消火薬剤を使用する")}
    ${line.foam.enabled ? renderFoamForm(line, i) : ""}

    <div class="sep"></div>
    <button class="btn danger block" data-action="removeLine" data-index="${i}">この放水線を削除</button>
  `;
}

/** 選択中のノズルが持つ流量調整の段階を返す（無ければ null） */
function flowStepsFor(line) {
  const n = line.presetId ? products.findNozzle(line.presetId) : null;
  if (n && Array.isArray(n.flowStepsLpm) && n.flowStepsLpm.length) return n.flowStepsLpm;
  return null;
}

/**
 * 放水量の入力欄。
 * ガンタイプ（定流量ノズル）は流量調整リングの段階で流量が決まるため、
 * 段階選択モードを用意し、選んだ値が摩擦損失・送水圧力・反動力・
 * 泡の原液量・複数隊の合計流量にそのまま反映される。
 */
function renderFlowField(line, i, r, selected) {
  const p = `lines.${i}`;
  const type = settings.nozzleTypes[line.nozzleType] || {};
  const steps = flowStepsFor(line);
  const isConstant = !!type.constantFlow;

  const modes = [{ value: "auto", label: "口径から算出" }];
  if (isConstant || steps) modes.push({ value: "steps", label: "流量調整" });
  modes.push({ value: "manual", label: "手動入力" });

  let body = "";
  if (line.flowMode === "steps") {
    body = steps
      ? `<div class="mt">
           ${choices(`${p}.flowStepLpm`, steps.map((s) => ({
             value: s, label: s === 0 ? "停止" : `${s}` })))}
           <p class="hint">
             ${esc(selected ? selected.name : "")} の流量調整段階（L/min）
             ${selected && selected.ratedPressureMpa
               ? `／ ${selected.ratedPressureMpa} MPa 時` : ""}
           </p>
         </div>`
      : `<div class="mt">
           ${stepper(`${p}.flowStepLpm`, { step: 50, min: 0, max: 6000, unit: "L/min" })}
           <p class="hint">
             この製品には流量調整の段階が登録されていません。
             設定画面の製品プリセットで段階を登録すると、ボタン選択になります。
           </p>
         </div>`;
  } else if (line.flowMode === "manual") {
    body = `<div class="mt">${numInput(`${p}.flowManual`, { unit: "L/min", placeholder: "例 480" })}</div>`;
  }

  let source;
  if (r.flowMode === "steps") source = "（流量調整で設定）";
  else if (r.flowIsManual) source = "（手動）";
  else source = `（口径 ${line.nozzleDiameter}mm・${f(r.tipPressure, 2)}MPa からの理論値）`;

  return `
    <div class="field">
      <label>放水量</label>
      ${choices(`${p}.flowMode`, modes)}
      ${body}
      <p class="hint">
        適用値：<strong>${f(r.flowLpm, 0)} L/min</strong> ${source}
      </p>
      ${r.shutoff ? `<div class="notice danger small">
        <strong>流量 0（締切）です。</strong>
        放水していない状態でポンプを回し続けるとポンプ内の水温が上昇します。
        待機が長くなる場合は余水弁・冷却水を開いてください（「診断」タブの締切運転を参照）。
      </div>` : ""}
    </div>`;
}

function renderPresetInfo(n, i) {
  const favs = store.getFavorites();
  const isFav = favs.includes(n.id);
  const rows = [];
  if (n.nozzleDiameterMm) rows.push(["ノズル口径", `${n.nozzleDiameterMm} mm`]);
  if (n.nominalMm) rows.push(["呼び径（結合金具）", `${n.nominalMm}`]);
  if (n.ratedPressureMpa) rows.push(["定格使用圧力", `${n.ratedPressureMpa} MPa`]);
  if (n.ratedFlowLpm) rows.push(["定格放水量", `${n.ratedFlowLpm} L/min`]);
  if (n.massKg) rows.push(["質量", `${n.massKg} kg`]);

  return `
    <div class="notice info" style="margin-top:8px">
      <div class="row" style="justify-content:space-between;margin-bottom:6px">
        <strong>${esc(products.manufacturerName(n.mfr))}／${esc(n.name)}</strong>
        <button class="btn ghost" style="min-height:34px;padding:2px 10px"
          data-action="toggleFav" data-fav="${esc(n.id)}">${isFav ? "★ お気に入り" : "☆ 登録"}</button>
      </div>
      ${rows.length
        ? `<dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`
        : `<span class="small">数値仕様がメーカー公開情報にありません。設定画面で追記できます。</span>`}
      ${n.specNote ? `<p class="small" style="margin:6px 0 0">${esc(n.specNote)}</p>` : ""}
      ${!n.verified ? `<span class="badge unverified" style="margin-top:6px">未検証／汎用値</span>` : ""}
      ${n.url ? `<p class="small" style="margin:6px 0 0"><a href="${esc(n.url)}" target="_blank" rel="noopener">公式ページで仕様を確認</a></p>` : ""}
    </div>`;
}

function renderFoamForm(line, i) {
  const p = `lines.${i}.foam`;
  return `
    <div class="field mt">
      <label>混合率</label>
      ${choices(`${p}.mixRate`, DEFAULT_MIX_RATES.map((r) => ({ value: r, label: `${r}%` })))}
      <div class="mt">${stepper(`${p}.mixRate`, { step: 0.5, min: 0, max: 20, unit: "%", digits: 1 })}</div>
    </div>

    <div class="field">
      <label>原液種別（記録用ラベル・計算には影響しません）</label>
      ${textInput(`${p}.agentLabel`, "例：水成膜3%")}
    </div>

    <div class="field">
      <label>混合器（プロポーショナー）</label>
      <select data-input="${p}.proportioner">
        ${Object.entries(settings.proportioners).map(([k, v]) =>
          `<option value="${esc(k)}" ${line.foam.proportioner === k ? "selected" : ""}>
             ${esc(v.label)}（差圧 ${v.dP} MPa）
           </option>`).join("")}
      </select>
      <div class="mt">
        <label class="field-label">差圧を手動指定する場合（0 で機種既定値）</label>
        ${stepper(`${p}.dPOverride`, { step: 0.05, min: 0, max: 1.5, unit: "MPa", digits: 2 })}
      </div>
    </div>

    <div class="field">
      <label>放水継続予定時間</label>
      ${stepper(`${p}.durationMin`, { step: 1, min: 0, max: 240, unit: "分" })}
    </div>

    <div class="field">
      <label>保有原液量（任意）</label>
      ${stepper(`${p}.stockL`, { step: 10, min: 0, max: 5000, unit: "L" })}
    </div>`;
}

/* =====================================================================
 * 機能要件A/C/D：結果表示
 * ===================================================================== */

function renderDischargeResult() {
  const host = $("#dischargeResult");
  const r = calc.calcDischarge(state.lines, settings);
  if (!r.governing) {
    host.innerHTML = `<p class="muted">放水線がありません。</p>`;
    return;
  }

  host.innerHTML = r.lines.map((L) => {
    const isGov = L.id === r.governing.id;
    return `
    <div class="card" style="background:var(--bg)">
      <div class="row" style="justify-content:space-between;margin-bottom:8px">
        <strong>${esc(L.name)}</strong>
        ${isGov && r.lines.length > 1 ? `<span class="badge governing">基準系統</span>` : ""}
      </div>

      <div class="big-stat">
        <div class="label">必要送水圧力（ポンプ吐出）</div>
        <div class="value accent">${f(L.effectivePumpPressure, 2)}<span class="unit">MPa</span></div>
        ${L.foam ? `<div class="small muted">泡なしの場合 ${f(L.pumpPressure, 2)} MPa
          ＋ 混合器差圧 ${f(L.foam.proportionerDp, 2)} MPa</div>` : ""}
      </div>

      <div class="stat-grid">
        <div class="big-stat">
          <div class="label">放水量${L.flowMode === "steps" ? "（流量調整）" : ""}</div>
          <div class="value blue">${f(L.flowLpm, 0)}<span class="unit">L/min</span></div>
        </div>
        <div class="big-stat">
          <div class="label">ノズル反動力</div>
          <div class="value">${f(L.reaction.newton, 0)}<span class="unit">N</span></div>
          <div class="small muted">${f(L.reaction.kgf, 1)} kgf
            ${L.reaction.mode === "flow" ? "／流量ベース" : "／口径ベース"}</div>
        </div>
      </div>

      ${L.shutoff ? `
        <div class="notice danger">
          <strong>流量 0（締切）です。</strong>
          放水がないため摩擦損失・反動力は発生しませんが、
          この状態でポンプを回し続けると水温が上昇します。
        </div>`
      : `
        <div class="notice ${L.crew.crew >= 3 ? "warn" : "info"}">
          必要保持人員の目安：<strong>${L.crew.crew} 名</strong>（${esc(L.crew.note)}）<br>
          <span class="small">反動力は損失を考慮しない理論値です。実測とは差異があり、
          目安人数のしきい値とあわせて<strong>要検証の参考値</strong>です。</span>
        </div>`}
      ${L.constantFlow && L.flowMode === "steps" ? renderFlowStepComparison(L) : ""}

      <details class="breakdown">
        <summary>内訳を見る</summary>
        <div class="body">
          <dl class="kv">
            <dt>ノズル先端必要圧力</dt><dd>${f(L.tipPressure, 3)} MPa</dd>
            <dt>摩擦損失（区間合計）</dt><dd>${f(L.friction.total, 3)} MPa</dd>
            <dt>高低差補正（${f(L.elevationM, 0)} m）</dt><dd>${f(L.elevationPressure, 3)} MPa</dd>
            ${L.foam ? `<dt>混合器差圧</dt><dd>${f(L.foam.proportionerDp, 3)} MPa</dd>` : ""}
            <dt class="total">送水圧力 合計</dt>
            <dd class="total">${f(L.effectivePumpPressure, 3)} MPa</dd>
          </dl>

          <div class="sep"></div>
          <div class="field-label">区間別の摩擦損失</div>
          <div class="scroll-x">
            <table class="data">
              <thead><tr><th>区間</th><th>口径</th><th>本数</th><th>延長</th><th>K</th><th>損失</th></tr></thead>
              <tbody>
                ${L.friction.breakdown.map((b, i) => `
                  <tr>
                    <td>${i + 1}</td>
                    <td>${b.diameter} mm</td>
                    <td>${b.count} 本</td>
                    <td>${f(b.lengthM, 0)} m</td>
                    <td>${b.k === null ? "未設定" : f(b.k, 1)}</td>
                    <td>${b.missingK ? "—" : `${f(b.pressure, 3)} MPa`}</td>
                  </tr>`).join("")}
              </tbody>
            </table>
          </div>
          ${L.friction.breakdown.some((b) => b.missingK)
            ? `<div class="notice danger mt">係数 K が未設定の口径があります。設定画面で登録してください。</div>` : ""}

          <div class="sep"></div>
          <div class="field-label">反動力の計算</div>
          ${(() => {
            const t = settings.nozzleTypes[
              state.lines.find((x) => x.id === L.id)?.nozzleType] || {};
            return L.reaction.mode === "flow"
              ? `<dl class="kv">
                   <dt>式（流量ベース）</dt>
                   <dd>F = ${f(t.reactionFlowCoeff, 4)} × Q × √P</dd>
                   <dt>放水量 Q</dt><dd>${f(L.flowLpm, 0)} L/min</dd>
                   <dt>先端圧力 P</dt><dd>${f(L.tipPressure, 3)} MPa</dd>
                   <dt class="total">反動力 F</dt>
                   <dd class="total">${f(L.reaction.newton, 1)} N ／ ${f(L.reaction.kgf, 2)} kgf</dd>
                 </dl>
                 <p class="hint">
                   流量調整でオリフィス面積が変わる種別のため、口径ではなく
                   確定した流量から運動量式で算出しています。
                 </p>`
              : `<dl class="kv">
                   <dt>式（口径ベース）</dt>
                   <dd>F = ${f(t.reactionCoeff, 4)} × D² × P</dd>
                   <dt>ノズル口径 D</dt><dd>${L.nozzleDiameter} mm</dd>
                   <dt>先端圧力 P</dt><dd>${f(L.tipPressure, 3)} MPa</dd>
                   <dt class="total">反動力 F</dt>
                   <dd class="total">${f(L.reaction.newton, 1)} N ／ ${f(L.reaction.kgf, 2)} kgf</dd>
                 </dl>`;
          })()}
        </div>
      </details>

      ${L.foam ? renderFoamResult(L.foam) : ""}
    </div>`;
  }).join("") + `
    <div class="big-stat">
      <div class="label">全線の総放水量</div>
      <div class="value blue">${f(r.totalFlow, 0)}<span class="unit">L/min</span></div>
    </div>
    ${r.lines.length > 1 ? `<div class="notice info">
      ポンプ吐出圧は最も高い圧力を要する系統（${esc(r.governing.name)}）に合わせています。
      他系統は減圧弁・ノズル調整等で対応する前提です。
    </div>` : ""}`;
}

/**
 * 流量調整の段階ごとに、送水圧力・反動力・必要人員がどう変わるかを一覧にする。
 * 現場で「何段に絞れば何名で保持できるか」を即座に判断するための表。
 */
function renderFlowStepComparison(L) {
  const line = state.lines.find((x) => x.id === L.id);
  if (!line) return "";
  const steps = flowStepsFor(line);
  if (!steps || steps.length < 2) return "";

  const rows = steps.map((s) => {
    const probe = { ...line, flowMode: "steps", flowStepLpm: s };
    const r = calc.calcLine(probe, settings);
    return { s, r, current: Number(line.flowStepLpm) === s };
  });

  return `
  <details class="breakdown">
    <summary>流量調整の段階ごとの比較</summary>
    <div class="body scroll-x">
      <table class="data">
        <thead>
          <tr><th>段階</th><th>送水圧力</th><th>摩擦損失</th><th>反動力</th><th>目安人員</th></tr>
        </thead>
        <tbody>
          ${rows.map(({ s, r, current }) => `
            <tr style="${current ? "background:rgba(255,107,53,.12)" : ""}">
              <td>${s === 0 ? "停止" : `${s} L/min`}${current ? " ●" : ""}</td>
              <td>${f(r.effectivePumpPressure, 2)} MPa</td>
              <td>${f(r.friction.total, 3)} MPa</td>
              <td>${r.shutoff ? "—" : `${f(r.reaction.newton, 0)} N`}</td>
              <td>${r.shutoff ? "—" : `${r.crew.crew} 名`}</td>
            </tr>`).join("")}
        </tbody>
      </table>
      <p class="hint">● が現在の設定です。流量を絞ると摩擦損失・反動力とも下がり、
      必要送水圧力と保持人員が減ります。</p>
    </div>
  </details>`;
}

function renderFoamResult(foam) {
  return `
  <details class="breakdown" open>
    <summary>泡消火薬剤（混合率 ${f(foam.mixRate, 1)}%）</summary>
    <div class="body">
      <div class="stat-grid">
        <div class="big-stat">
          <div class="label">原液使用量</div>
          <div class="value">${f(foam.concentrateLpm, 1)}<span class="unit">L/min</span></div>
        </div>
        <div class="big-stat">
          <div class="label">水使用量</div>
          <div class="value">${f(foam.waterLpm, 0)}<span class="unit">L/min</span></div>
        </div>
      </div>
      <dl class="kv mt">
        ${foam.agentLabel ? `<dt>原液種別</dt><dd>${esc(foam.agentLabel)}</dd>` : ""}
        <dt>混合器</dt><dd>${esc(foam.proportionerLabel)}</dd>
        <dt>入口−出口 差圧</dt><dd>${f(foam.proportionerDp, 2)} MPa</dd>
        <dt>放水継続予定 ${f(foam.durationMin, 0)} 分での原液総使用量</dt>
        <dd>${f(foam.totalConcentrateL, 1)} L</dd>
        ${foam.stockL > 0
          ? `<dt class="total">保有 ${f(foam.stockL, 0)} L での連続使用可能時間</dt>
             <dd class="total">${calc.fmtMinutes(foam.sustainableMin)}</dd>` : ""}
      </dl>
      <div class="notice warn mt small">
        混合器の入口−出口 必要圧力差は機種・混合率設定により変わります。
        <strong>メーカー規定値での検証が必要です。</strong>
      </div>
    </div>
  </details>`;
}

/* =====================================================================
 * 機能要件B：水利側
 * ===================================================================== */

function renderSourceForm() {
  const host = $("#sourceForm");
  const s = state.source;
  const typeDef = settings.waterSourceTypes[s.sourceType] || {};

  host.innerHTML = `
    <div class="field">
      <label>水利種別</label>
      ${choices("source.sourceType", Object.entries(settings.waterSourceTypes)
        .map(([k, v]) => ({ value: k, label: v.label })))}
    </div>

    ${typeDef.hasPressure ? `
      <div class="field">
        <label>消火栓口径</label>
        ${choices("source.hydrantDiameter", HYDRANT_DIAMETERS.map((d) => ({ value: d, label: `${d}mm` })))}
      </div>
      <div class="field">
        <label>消火栓圧力（実測値）</label>
        ${stepper("source.hydrantPressure", { step: 0.05, min: 0, max: 2, unit: "MPa", digits: 2 })}
      </div>` : ""}

    ${typeDef.limited ? `
      <div class="field">
        ${toggle("source.unlimited", "水量無制限として扱う")}
        ${!s.unlimited ? `
          <label class="mt">水量</label>
          ${stepper("source.volumeM3", { step: 5, min: 0, max: 2000, unit: "m³" })}` : ""}
      </div>` : ""}

    <div class="field">
      <label>送水流量（この水利から送る量）</label>
      ${stepper("source.flowLpm", { step: 50, min: 0, max: 6000, unit: "L/min" })}
      ${state.lines.length ? `
        <button class="btn ghost block mt" data-action="pullFlowFromLines">
          放水側の総放水量 ${f(calc.calcDischarge(state.lines, settings).totalFlow, 0)} L/min を取り込む
        </button>` : ""}
    </div>

    <div class="field">
      <label>水利から先（中継）の距離</label>
      ${stepper("source.distanceM", { step: 20, min: 0, max: 2000, unit: "m" })}
    </div>

    <div class="field">
      <label>中継配管の口径</label>
      ${choices("source.relayDiameter", HOSE_DIAMETERS.map((d) => ({ value: d, label: `${d}mm` })))}
    </div>

    <div class="field">
      ${toggle("source.relayAuto", "ホース本数を距離から自動算出する")}
      <div class="mt">${stepper("source.relayCount", { step: 1, min: 0, max: 100, unit: "本" })}</div>
      <p class="hint">
        自動算出：${f(state.source.distanceM, 0)} m ÷ ${settings.hoseLength} m
        = ${calc.hoseCountFromDistance(state.source.distanceM, settings.hoseLength)} 本（四捨五入）
      </p>
    </div>

    <div class="field">
      <label>高低差（水利→中継先。上りが＋）</label>
      ${stepper("source.elevationM", { step: 1, min: -200, max: 200, unit: "m" })}
    </div>

    <div class="field">
      <label>中継先ポンプの吸込側に残す圧力</label>
      ${stepper("source.requiredInletPressure", { step: 0.05, min: 0, max: 1, unit: "MPa", digits: 2 })}
      <p class="hint">中継送水で受け側ポンプに必要な残圧。既定 0.15 MPa（要検証の参考値）。</p>
    </div>`;
}

function renderSourceResult() {
  const host = $("#sourceResult");
  const r = calc.calcWaterSource(state.source, settings);

  host.innerHTML = `
    ${r.isHydrant ? `
      <div class="big-stat">
        <div class="label">中継先で得られる圧力（到達可能圧力）</div>
        <div class="value ${r.shortfall > 0 ? "" : "accent"}"
             style="${r.shortfall > 0 ? "color:var(--danger)" : ""}">
          ${f(r.reachablePressure, 2)}<span class="unit">MPa</span>
        </div>
        <div class="small muted">消火栓圧力 ${f(r.hydrantPressure, 2)} − 摩擦損失 ${f(r.friction.total, 3)}
          − 高低差 ${f(r.elevationPressure, 3)} MPa</div>
      </div>
      ${r.shortfall > 0 ? `
        <div class="notice danger">
          <strong>残圧不足：${f(r.shortfall, 2)} MPa 足りません。</strong><br>
          中継ポンプの介在、ホース口径の拡大、送水流量の抑制などの検討が必要です。
        </div>` : `
        <div class="notice info">
          必要残圧 ${f(r.requiredInletPressure, 2)} MPa に対し
          ${f(r.reachablePressure - r.requiredInletPressure, 2)} MPa の余裕があります。
        </div>`}
    ` : ""}

    <div class="big-stat">
      <div class="label">中継送水に必要な圧力</div>
      <div class="value accent">${f(r.requiredRelayPressure, 2)}<span class="unit">MPa</span></div>
      <div class="small muted">残圧 ${f(r.requiredInletPressure, 2)} ＋ 摩擦損失 ${f(r.friction.total, 3)}
        ＋ 高低差 ${f(r.elevationPressure, 3)} MPa</div>
    </div>

    ${r.limited ? `
      <div class="big-stat">
        <div class="label">持続可能放水時間（目安）</div>
        <div class="value blue">${calc.fmtMinutes(r.sustainableMin)}</div>
        <div class="small muted">水量 ${f(r.volumeM3, 0)} m³ ÷ 流量 ${f(r.flowLpm, 0)} L/min。
          ポンプの吸水損失・残水は考慮していません。</div>
      </div>` : ""}

    <details class="breakdown">
      <summary>内訳を見る</summary>
      <div class="body">
        <dl class="kv">
          <dt>水利種別</dt><dd>${esc(r.sourceLabel)}</dd>
          <dt>送水流量</dt><dd>${f(r.flowLpm, 0)} L/min</dd>
          <dt>中継距離</dt><dd>${f(state.source.distanceM, 0)} m</dd>
          <dt>中継ホース</dt>
          <dd>${state.source.relayDiameter} mm × ${state.source.relayCount} 本
            = ${f(state.source.relayCount * settings.hoseLength, 0)} m</dd>
          <dt>摩擦損失係数 K</dt>
          <dd>${f(settings.frictionK[state.source.relayDiameter], 1)}</dd>
          <dt class="total">摩擦損失</dt>
          <dd class="total">${f(r.friction.total, 3)} MPa
            （${f(calc.pressureToHead(r.friction.total), 1)} m）</dd>
        </dl>
      </div>
    </details>`;
}

/* =====================================================================
 * 機能要件E：複数隊同時運用
 * ===================================================================== */

function renderSupplyForm() {
  const host = $("#supplyForm");
  host.innerHTML = `
    <div class="field">
      <label>供給可能流量</label>
      ${stepper("multi.supply.capacityLpm", { step: 100, min: 0, max: 20000, unit: "L/min" })}
      <button class="btn ghost block mt" data-action="pullCapacityFromSource">
        水利側の送水流量 ${f(state.source.flowLpm, 0)} L/min を取り込む
      </button>
    </div>
    <div class="field">
      ${toggle("multi.supply.unlimitedVolume", "水量無制限（自然水利等）")}
      ${!state.multi.supply.unlimitedVolume ? `
        <label class="mt">水源の総水量</label>
        ${stepper("multi.supply.volumeM3", { step: 5, min: 0, max: 2000, unit: "m³" })}` : ""}
    </div>`;
}

function renderTeams() {
  const host = $("#teamList");
  const teams = state.multi.teams;
  if (!teams.length) {
    host.innerHTML = `<p class="muted">参加隊が未登録です。下のボタンから追加してください。</p>`;
    return;
  }
  host.innerHTML = teams.map((t, i) => `
    <div class="item">
      <header data-action="toggleTeam" data-index="${i}">
        <span class="title">${esc(t.name)}</span>
        <span class="num">${f(t.flowLpm, 0)} L/min</span>
        <span class="muted">${t.open ? "▴" : "▾"}</span>
      </header>
      ${t.open ? `
      <div class="body">
        <div class="field"><label>隊名</label>${textInput(`multi.teams.${i}.name`, "第1小隊")}</div>
        <div class="field"><label>必要流量</label>
          ${stepper(`multi.teams.${i}.flowLpm`, { step: 50, min: 0, max: 6000, unit: "L/min" })}</div>
        <div class="field"><label>必要圧力</label>
          ${stepper(`multi.teams.${i}.pressureMpa`, { step: 0.05, min: 0, max: 3, unit: "MPa", digits: 2 })}</div>
        <div class="field"><label>優先順位（数字が大きいほど優先度が低い＝先に絞る）</label>
          ${stepper(`multi.teams.${i}.priority`, { step: 1, min: 1, max: 9, unit: "" })}</div>
        <div class="field"><label>絞り込み後の流量（0 で絞らない）</label>
          ${stepper(`multi.teams.${i}.throttleLpm`, { step: 50, min: 0, max: 6000, unit: "L/min" })}</div>
        <button class="btn danger block" data-action="removeTeam" data-index="${i}">この隊を削除</button>
      </div>` : ""}
    </div>`).join("");
}

function renderMultiResult() {
  const host = $("#multiResult");
  const r = calc.calcMultiTeam(state.multi.teams, state.multi.supply);

  if (!r.teams.length) {
    host.innerHTML = `<p class="muted">参加隊が未登録です。</p>`;
    return;
  }

  host.innerHTML = `
    <div class="stat-grid">
      <div class="big-stat">
        <div class="label">合計必要流量</div>
        <div class="value ${r.overCapacity ? "" : "blue"}"
             style="${r.overCapacity ? "color:var(--danger)" : ""}">
          ${f(r.totalDemand, 0)}<span class="unit">L/min</span></div>
      </div>
      <div class="big-stat">
        <div class="label">ポンプ吐出圧力</div>
        <div class="value accent">${f(r.pumpDischargePressure, 2)}<span class="unit">MPa</span></div>
      </div>
    </div>

    ${r.overCapacity ? `
      <div class="notice danger">
        <strong>水源能力を超過しています。</strong>
        合計 ${f(r.totalDemand, 0)} L/min に対し供給可能は ${f(r.capacity, 0)} L/min です
        （${f(r.totalDemand - r.capacity, 0)} L/min 超過）。<br>
        放水量の調整または水利の追加が必要です。
        ${r.suggestions.length ? `
          <div class="mt small">
            <strong>優先順位の低い隊から絞る場合の目安</strong>
            <ul style="margin:6px 0 0;padding-left:1.2em">
              ${r.suggestions.map((s) =>
                `<li>${esc(s.name)}：−${f(s.cutLpm, 0)} L/min → ${f(s.afterLpm, 0)} L/min</li>`).join("")}
            </ul>
          </div>` : ""}
      </div>` : `
      <div class="notice info">
        供給可能 ${f(r.capacity, 0)} L/min に対し余裕 ${f(r.surplus, 0)} L/min です。
      </div>`}

    ${r.governing ? `
      <div class="notice warn small">
        ポンプ吐出圧は最も高い圧力を要求する系統（<strong>${esc(r.governing.name)}</strong>：
        ${f(r.governing.pressureMpa, 2)} MPa）を基準にしています。
        他系統は減圧弁・調整等で対応する前提です。
      </div>` : ""}

    ${r.depletionMin != null ? `
      <div class="big-stat">
        <div class="label">水源が持つ時間（目安）</div>
        <div class="value">${calc.fmtMinutes(r.depletionMin)}</div>
        <div class="small muted">総水量 ${f(state.multi.supply.volumeM3, 0)} m³
          ÷ 合計 ${f(r.totalDemand, 0)} L/min</div>
      </div>` : ""}

    <details class="breakdown">
      <summary>隊別の一覧</summary>
      <div class="body scroll-x">
        <table class="data">
          <thead><tr><th>隊</th><th>優先</th><th>必要流量</th><th>適用流量</th><th>必要圧力</th></tr></thead>
          <tbody>
            ${r.teams.map((t) => `
              <tr>
                <td>${esc(t.name)}</td>
                <td>${t.priority ?? "-"}</td>
                <td>${f(t.flowLpm, 0)}</td>
                <td>${f(t.effectiveFlow, 0)}</td>
                <td>${f(t.pressureMpa, 2)}</td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>
    </details>`;
}

/* =====================================================================
 * 圧力計・連成計の指度からのトラブルシューティング
 * ===================================================================== */

const SEVERITY_LABEL = { danger: "重大", warn: "要是正", info: "調整" };

function renderTrouble() {
  renderTroubleFilters();
  renderTroubleList();
  renderVacuumTable();
}

function renderTroubleFilters() {
  // 「指定なし」を先頭に置いた単一選択のチップ群
  const build = (path, list) =>
    `<div class="choices chips" data-choice="${path}">` +
    [{ id: "", label: "指定なし" }].concat(list).map((s) => {
      const cur = String(getPath(path) ?? "");
      return `<button type="button" class="choice" data-value="${esc(s.id)}"
                aria-pressed="${s.id === cur}">${esc(s.label)}</button>`;
    }).join("") + `</div>`;

  $("#compoundFilter").innerHTML = build("trouble.compound", COMPOUND_SYMPTOMS);
  $("#pressureFilter").innerHTML = build("trouble.pressure", PRESSURE_SYMPTOMS);
}

/** 絞り込み条件に合うトラブルを、一致度の高い順に返す */
function filterTroubles() {
  const { compound, pressure } = state.trouble;
  if (!compound && !pressure) {
    return { list: TROUBLE_ENTRIES, filtered: false };
  }
  const scored = TROUBLE_ENTRIES
    .map((e) => {
      let score = 0;
      if (compound && e.compound.includes(compound)) score++;
      if (pressure && e.pressure.includes(pressure)) score++;
      return { e, score };
    })
    .filter((x) => x.score > 0)
    // 両方の指度に一致するものを上に出す
    .sort((a, b) => b.score - a.score);
  return { list: scored.map((x) => x.e), filtered: true, scored };
}

function renderTroubleList() {
  const host = $("#troubleList");
  const title = $("#troubleListTitle");
  const { list, filtered, scored } = filterTroubles();

  title.textContent = filtered
    ? `該当するトラブル（${list.length} 件）`
    : `トラブル一覧（${list.length} 件）`;

  if (!list.length) {
    host.innerHTML = `
      <p class="muted">その指度の組み合わせに該当する項目がありません。</p>
      <p class="hint">片方だけで絞り込むか、絞り込みを解除して一覧から探してください。
      計器の指度が実態と合わない場合は、導圧管の凍結や計器自体の故障も疑ってください。</p>`;
    return;
  }

  const bothMatch = filtered && scored[0] && scored[0].score === 2;

  host.innerHTML =
    (bothMatch
      ? `<div class="notice info small">両方の指度に一致する項目を上に表示しています。</div>`
      : "") +
    list.map((e, i) => {
      const s = filtered ? scored[i].score : 0;
      return `
      <details class="trouble ${esc(e.severity)}" ${filtered && i === 0 ? "open" : ""}>
        <summary>
          <span class="sev ${esc(e.severity)}">${SEVERITY_LABEL[e.severity]}</span>
          <span>${esc(e.title)}</span>
          ${s === 2 ? `<span class="badge governing">両方一致</span>` : ""}
        </summary>
        <div class="body">
          <p class="small" style="margin-top:0">${esc(e.summary)}</p>

          <div class="gauge-sign"><strong>指度の見方：</strong>${esc(e.gaugeSign)}</div>

          <h4>その他の兆候</h4>
          <ul>${e.signs.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>

          <h4>考えられる原因</h4>
          <ul>${e.causes.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>

          <h4>措置</h4>
          <ul class="actions">${e.actions.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>

          ${e.note ? `<div class="notice ${e.severity === "danger" ? "danger" : "warn"} small mt">
            ${esc(e.note)}</div>` : ""}
        </div>
      </details>`;
    }).join("");
}

function renderVacuumTable() {
  const host = $("#vacuumTable");
  host.innerHTML = `
    <div class="scroll-x">
      <table class="data">
        <thead>
          <tr><th>連成計の指度</th><th>相当する吸水高さ</th><th>目安</th></tr>
        </thead>
        <tbody>
          ${VACUUM_REFERENCE.map((v) => `
            <tr>
              <td>${v.mpa.toFixed(3)} MPa</td>
              <td>${f(calc.pressureToHead(-v.mpa), 1)} m</td>
              <td style="text-align:left">${esc(v.note)}</td>
            </tr>`).join("")}
        </tbody>
      </table>
    </div>
    <p class="hint">
      表の値は静水頭のみの換算です。実際の指度は<br>
      <code>指度 ＝ 実揚程 ＋ 吸管の摩擦損失 ＋ ストレーナ等の入口損失</code><br>
      となるため、同じ落差でも表より深くなります。
      <strong>指度が換算値より明らかに深い場合は、ストレーナの詰まりや吸管の
      折れなど吸込側の抵抗増大を疑ってください。</strong>
    </p>
    <p class="hint">
      規格上の目安：真空ポンプは大気圧の84%（≒ −0.085 MPa）の真空度を30秒以内に
      発生させること。最高真空度は 70cmHg（≒ −0.093 MPa）。
      実運用ではポンプと水面の落差は5〜6m以内が望ましく、限界の目安は約8mです。
    </p>`;
}

/* =====================================================================
 * 学習タブ
 * ---------------------------------------------------------------------
 * 検索練習を主、解説を従に置く。既定の入口は「演習を始める」で、
 * 解説カードは必要になったとき（誤答後・自分から開いたとき）に読ませる。
 * ===================================================================== */

let learning;          // 学習状況（srs の progress）
let session = null;    // 進行中の演習セッション

function persistLearning() {
  store.setLearning(learning);
}

function renderLearn() {
  if (session) {
    $("#learnHome").hidden = true;
    $("#learnSession").hidden = false;
    renderSession();
  } else {
    $("#learnHome").hidden = false;
    $("#learnSession").hidden = true;
    renderLearnSummary();
    renderCalibration();
    renderLearnDomains();
    renderLessonList();
  }
  renderDueBadge();
}

/** タブに復習件数のバッジを出す */
function renderDueBadge() {
  const btn = $("#tab-learn");
  if (!btn) return;
  const n = srs.dueItems(ITEMS, learning).length;
  const old = btn.querySelector(".due-dot");
  if (old) old.remove();
  if (n > 0) {
    const span = document.createElement("span");
    span.className = "due-dot";
    span.textContent = n > 99 ? "99+" : String(n);
    btn.appendChild(span);
  }
}

function renderLearnSummary() {
  const s = srs.summary(ITEMS, learning);
  $("#learnSummary").innerHTML = `
    <div class="stat-grid">
      <div class="big-stat">
        <div class="label">今日の出題</div>
        <div class="value accent">${s.dueCount}<span class="unit">問</span></div>
      </div>
      <div class="big-stat">
        <div class="label">全体の定着度</div>
        <div class="value blue">${Math.round(s.mastery * 100)}<span class="unit">%</span></div>
        <div class="bar"><span style="width:${Math.round(s.mastery * 100)}%"></span></div>
      </div>
    </div>

    ${s.risky > 0 ? `
      <div class="notice danger">
        <strong>自信をもって間違えた項目が ${s.risky} 件あります。</strong>
        現場で最も危険な状態なので、優先的に出題します。
      </div>` : ""}

    <div class="btn-row mt">
      <button class="btn primary block" data-action="startSession" data-mode="due">
        ${s.dueCount > 0 ? `演習を始める（${Math.min(s.dueCount, 10)}問）` : "復習期限の問題はありません"}
      </button>
    </div>
    <div class="btn-row">
      <button class="btn" data-action="startSession" data-mode="all">全問からランダム10問</button>
      ${s.risky > 0
        ? `<button class="btn danger" data-action="startSession" data-mode="risky">思い込みだけ復習</button>`
        : ""}
    </div>
    <p class="hint">
      学習済み ${s.learned} / ${s.total} 問。
      正解するほど次回の出題間隔が延びます（1日 → 3日 → 7日 → 16日 → 35日）。
      間隔を空けて思い出すほうが、読み返すより定着することが分かっています。
    </p>`;
}

function renderCalibration() {
  const c = srs.calibration(learning);
  const total = Object.values(c).reduce((a, b) => a + b, 0);
  const cell = (key, title, desc) => {
    const m = srs.CATEGORY_META[key];
    return `<div class="cell ${m.tone}">
      <div class="n">${c[key]}</div>
      <div class="t">${esc(title)}</div>
      <div class="d">${esc(desc)}</div>
    </div>`;
  };

  $("#learnCalibration").innerHTML = total === 0
    ? `<p class="muted">まだ解答がありません。演習を始めると、自信の申告と正誤のずれをここに表示します。</p>`
    : `
      <div class="calib">
        ${cell("confident_correct", "自信あり・正解", "確かな知識")}
        ${cell("confident_wrong",   "自信あり・不正解", "危険な思い込み。最優先で復習")}
        ${cell("unsure_correct",    "自信なし・正解", "まぐれの可能性。未定着")}
        ${cell("unsure_wrong",      "自信なし・不正解", "未学習。解説から")}
      </div>
      <p class="hint">
        知識そのものより、<strong>自分がどこを分かっていないかを正しく把握できているか</strong>が
        安全に直結します。右上（自信あり・不正解）はゼロを目指してください。
      </p>`;
}

function renderLearnDomains() {
  const m = srs.domainMastery(ITEMS, learning);
  $("#learnDomains").innerHTML = Object.entries(DOMAINS).map(([k, d]) => {
    const a = m[k] || { total: 0, learned: 0, risky: 0, mastery: 0 };
    const pct = Math.round(a.mastery * 100);
    return `
      <div class="field">
        <div class="row" style="justify-content:space-between">
          <span class="field-label" style="margin:0">${esc(d.label)}</span>
          <span class="small muted">${a.learned}/${a.total} 問　${pct}%</span>
        </div>
        <div class="bar"><span style="width:${pct}%"></span></div>
        ${a.risky > 0 ? `<p class="hint" style="color:var(--danger)">思い込み ${a.risky} 件</p>` : ""}
        <div class="btn-row mt">
          <button class="btn ghost" data-action="startSession" data-mode="domain" data-domain="${esc(k)}">
            この分野を演習
          </button>
        </div>
      </div>`;
  }).join("");
}

function renderLessonList() {
  $("#lessonList").innerHTML = `
    <p class="hint" style="margin-top:0">
      先に問題を解いてから読むほうが記憶に残ります。詰まったときの参照用としてどうぞ。
    </p>` +
    Object.entries(DOMAINS).map(([k, d]) => {
      const ls = LESSONS.filter((l) => l.domain === k);
      if (!ls.length) return "";
      return `
      <details class="breakdown">
        <summary>${esc(d.label)}（${ls.length}）</summary>
        <div class="body">
          ${ls.map((l) => `
            <details class="trouble info lesson-card">
              <summary>${esc(l.title)}</summary>
              <div class="body">${lessonBody(l)}</div>
            </details>`).join("")}
        </div>
      </details>`;
    }).join("");
}

function lessonBody(l) {
  return `
    <h4>なぜそうなるか</h4>
    <p>${esc(l.why)}</p>
    <h4>式</h4>
    <div class="formula">${esc(l.formula)}</div>
    <h4>例</h4>
    <p>${esc(l.example)}</p>
    <h4>つまずきやすい点</h4>
    <p class="muted">${esc(l.pitfall)}</p>`;
}

/* ---------- 演習セッション ---------- */

function startSession(mode, domain) {
  let pool = ITEMS;
  if (mode === "domain") pool = ITEMS.filter((i) => i.domain === domain);
  if (mode === "risky") {
    pool = ITEMS.filter((i) => {
      const s = learning.items[i.id];
      return s && s.confidentWrong > 0 && s.box === 0;
    });
  }

  let queue;
  if (mode === "all") {
    queue = pool.slice().sort(() => Math.random() - 0.5).slice(0, 10);
  } else {
    queue = srs.buildSession(pool, learning, 10);
    // 期限が来ていないときは、その分野から補充して空振りさせない
    if (!queue.length) queue = pool.slice().sort(() => Math.random() - 0.5).slice(0, 10);
  }

  if (!queue.length) {
    alert("出題できる問題がありません。");
    return;
  }

  session = { queue, index: 0, answered: null, input: "", results: [] };
  renderLearn();
  window.scrollTo({ top: 0 });
}

function renderSession() {
  // 再描画で入力中の数値が消えないように退避する
  const numEl = $("#numericAnswer");
  if (numEl) session.input = numEl.value;

  const it = session.queue[session.index];
  if (!it) return renderSessionEnd();

  const n = session.index + 1;
  const total = session.queue.length;
  $("#sessionProgress").innerHTML = `
    <div class="progress-line">
      <span>${n} / ${total} 問</span>
      <span class="badge">${esc(DOMAINS[it.domain].short)}</span>
      <span class="grow"></span>
      <button class="btn ghost" style="min-height:34px;padding:2px 10px"
              data-action="endSession">中断</button>
    </div>
    <div class="bar"><span style="width:${Math.round((session.index / total) * 100)}%"></span></div>`;

  $("#sessionBody").innerHTML = session.answered
    ? renderAnswered(it)
    : renderQuestion(it);
}

function renderQuestion(it) {
  let input = "";
  if (it.type === "choice") {
    input = it.choices.map((c, i) =>
      `<button class="opt" data-action="answer" data-choice="${i}">${esc(c)}</button>`).join("");
  } else if (it.type === "tf") {
    input = `
      <button class="opt" data-action="answer" data-choice="true">正しい</button>
      <button class="opt" data-action="answer" data-choice="false">誤り</button>`;
  } else {
    input = `
      <div class="row">
        <input class="grow" type="number" step="any" inputmode="decimal"
               id="numericAnswer" placeholder="数値を入力" value="${esc(session.input)}">
        <span class="muted small">${esc(it.unit || "")}</span>
      </div>`;
  }

  return `
    <div class="qcard">
      <div class="stem">${esc(it.q)}</div>
      ${input}
      <div class="sep"></div>
      <div class="field-label">解答するときの自信は？</div>
      <p class="hint" style="margin-top:0">
        自信の有無も一緒に記録します。「自信があるのに間違えている」項目を
        見つけ出すためで、正誤の判定には影響しません。
      </p>
      ${it.type === "numeric"
        ? `<div class="btn-row">
             <button class="btn primary" data-action="answerNumeric" data-confident="1">自信あり で解答</button>
             <button class="btn" data-action="answerNumeric" data-confident="0">自信なし で解答</button>
           </div>`
        : `<div class="btn-row">
             <button class="btn ${session.confident === false ? "" : "primary"}"
                     data-action="setConfidence" data-confident="1">自信あり</button>
             <button class="btn" data-action="setConfidence" data-confident="0">自信なし</button>
           </div>
           <p class="hint">自信を選んでから選択肢をタップしてください（既定は「自信あり」）。</p>`}
    </div>`;
}

function renderAnswered(it) {
  const a = session.answered;
  const meta = srs.CATEGORY_META[a.category];
  const lesson = it.lesson ? findLesson(it.lesson) : null;

  let review = "";
  if (it.type === "choice") {
    review = it.choices.map((c, i) => {
      const cls = i === it.answer ? "correct" : (i === a.given ? "wrong" : "");
      const mark = i === it.answer ? "○" : (i === a.given ? "×" : "　");
      return `<button class="opt ${cls}" disabled><span class="mark">${mark}</span>${esc(c)}</button>`;
    }).join("");
  } else if (it.type === "tf") {
    const label = (v) => (v ? "正しい" : "誤り");
    review = [true, false].map((v) => {
      const cls = v === it.answer ? "correct" : (v === a.given ? "wrong" : "");
      const mark = v === it.answer ? "○" : (v === a.given ? "×" : "　");
      return `<button class="opt ${cls}" disabled><span class="mark">${mark}</span>${label(v)}</button>`;
    }).join("");
  } else {
    review = `
      <dl class="kv">
        <dt>あなたの解答</dt><dd>${esc(a.given)} ${esc(it.unit || "")}</dd>
        <dt>正解</dt><dd>${it.answer} ${esc(it.unit || "")}</dd>
      </dl>`;
  }

  return `
    <div class="qcard">
      <div class="stem">${esc(it.q)}</div>
      ${review}

      <div class="feedback ${meta.tone}">
        <h5>${a.correct ? "正解" : "不正解"} — ${esc(meta.label)}</h5>
        <div class="small">${esc(meta.note)}</div>
        <p class="why"><strong>なぜ：</strong>${esc(it.why)}</p>
        ${it.miss ? `<p class="miss"><strong>つまずきやすい点：</strong>${esc(it.miss)}</p>` : ""}
      </div>

      ${a.nextDays !== null ? `<p class="hint">
        次回の出題は約 ${a.nextDays} 日後です（箱 ${a.box} / ${srs.MAX_BOX}）。
      </p>` : ""}

      ${lesson ? `
        <details class="trouble info lesson-card mt" ${a.correct ? "" : "open"}>
          <summary>解説：${esc(lesson.title)}</summary>
          <div class="body">${lessonBody(lesson)}</div>
        </details>` : ""}

      ${it.tryIt ? `
        <button class="btn block mt" data-action="tryIt" data-item="${esc(it.id)}">
          ${esc(it.tryIt.label)}
        </button>` : ""}

      <div class="btn-row mt">
        <button class="btn primary block" data-action="nextQuestion">
          ${session.index + 1 >= session.queue.length ? "結果を見る" : "次の問題へ"}
        </button>
      </div>
    </div>`;
}

function renderSessionEnd() {
  const r = session.results;
  const correct = r.filter((x) => x.correct).length;
  const risky = r.filter((x) => x.category === "confident_wrong");

  $("#sessionProgress").innerHTML = "";
  $("#sessionBody").innerHTML = `
    <h2 style="margin-top:0">演習おわり</h2>
    <div class="stat-grid">
      <div class="big-stat">
        <div class="label">正答</div>
        <div class="value accent">${correct}<span class="unit">/ ${r.length}</span></div>
      </div>
      <div class="big-stat">
        <div class="label">危険な思い込み</div>
        <div class="value" style="${risky.length ? "color:var(--danger)" : ""}">${risky.length}<span class="unit">件</span></div>
      </div>
    </div>

    ${risky.length ? `
      <div class="notice danger">
        <strong>自信をもって間違えた項目：</strong>
        <ul style="margin:6px 0 0;padding-left:1.2em">
          ${risky.map((x) => `<li>${esc(x.q)}</li>`).join("")}
        </ul>
        <div class="small mt">これらは次回の演習で最初に出題されます。</div>
      </div>` : ""}

    <div class="btn-row mt">
      <button class="btn primary block" data-action="endSession">学習画面に戻る</button>
    </div>`;
}

/** 解答を採点して記録する */
function submitAnswer(it, given, confident) {
  let correct;
  if (it.type === "numeric") {
    correct = srs.numericCorrect(given, it.answer, it.tolerance ?? 0.05);
  } else {
    correct = given === it.answer;
  }

  const graded = srs.gradeItem(learning, it.id, correct, confident);
  learning = graded.progress;
  persistLearning();

  session.answered = {
    given,
    correct,
    category: graded.category,
    box: graded.state.box,
    nextDays: srs.BOX_DAYS[graded.state.box]
  };
  session.results.push({ id: it.id, q: it.q, correct, category: graded.category });
  renderLearn();
}

/** 問題から計算タブへ条件を流し込む（応用・統合） */
function applyTryIt(itemId) {
  const it = ITEMS.find((x) => x.id === itemId);
  if (!it || !it.tryIt) return;
  const t = it.tryIt;
  const base = newLine(1);
  state.lines = [{
    ...base,
    name: "学習からの条件",
    presetId: t.presetId || "",
    nozzleType: t.nozzleType || base.nozzleType,
    nozzleDiameter: t.nozzleDiameter ?? base.nozzleDiameter,
    tipPressureOverride: t.tipPressureOverride ?? "",
    flowMode: t.flowMode || "auto",
    flowManual: t.flowManual ?? "",
    flowStepLpm: t.flowStepLpm ?? 0,
    segments: t.segments ? structuredClone(t.segments) : base.segments,
    elevation: t.elevation ?? 0,
    open: true
  }];
  session = null;
  persist();
  switchTab("panel-discharge");
  renderAll();
}

/* =====================================================================
 * 設定画面
 * ===================================================================== */

function renderSettings() {
  renderCoeffSetPicker();
  renderFrictionKForm();
  renderNozzleTypeForm();
  renderMiscForm();
  renderCrewForm();
  renderProportionerForm();
  renderProductAdmin();
}

function renderCoeffSetPicker() {
  const host = $("#coeffSetPicker");
  host.innerHTML = Object.entries(COEFF_PRESETS).map(([k, p]) => `
    <div class="card" style="background:var(--bg);margin-bottom:8px">
      <div class="row" style="justify-content:space-between;gap:10px">
        <div class="grow">
          <strong>${esc(p.label)}</strong>
          <div class="small muted">${esc(p.note)}</div>
          <div class="small muted">K = ${Object.entries(p.K).map(([d, v]) => `${d}mm:${v}`).join(" / ")}</div>
        </div>
        <button class="btn ${settings.coeffSet === k ? "primary" : ""}"
                data-action="applyCoeffPreset" data-preset="${esc(k)}">
          ${settings.coeffSet === k ? "使用中" : "適用"}
        </button>
      </div>
    </div>`).join("");
}

function renderFrictionKForm() {
  const host = $("#frictionKForm");
  host.innerHTML = HOSE_DIAMETERS.map((d) => {
    const k = settings.frictionK[d];
    const mpaPerHose = (k ?? 0) * K_TO_MPA_PER_HOSE * (settings.hoseLength / 20);
    return `
      <div class="field">
        <label>${d} mm ホース</label>
        <div class="row">
          <input class="grow" type="number" step="0.1" inputmode="decimal"
                 data-setting="frictionK.${d}" value="${k ?? ""}">
          <span class="muted small">m/100m</span>
        </div>
        <p class="hint">≒ ${f(mpaPerHose, 4)} MPa ／ ${settings.hoseLength}m 1本 ／ (m³/min)²</p>
      </div>`;
  }).join("");
}

function renderNozzleTypeForm() {
  const host = $("#nozzleTypeForm");
  host.innerHTML = Object.entries(settings.nozzleTypes).map(([k, v]) => `
    <div class="card" style="background:var(--bg);margin-bottom:8px">
      <strong>${esc(v.label)}</strong>
      <div class="field mt">
        <label>先端必要圧力</label>
        <div class="row">
          <input class="grow" type="number" step="0.05" inputmode="decimal"
                 data-setting="nozzleTypes.${k}.tipPressure" value="${v.tipPressure}">
          <span class="muted small">MPa</span>
        </div>
      </div>
      <div class="field">
        <label>反動力の算出方法</label>
        <select data-setting-str="nozzleTypes.${k}.reactionMode">
          <option value="bore" ${v.reactionMode === "bore" ? "selected" : ""}>
            口径ベース F = C·D²·P（口径が一定のノズル）</option>
          <option value="flow" ${v.reactionMode === "flow" ? "selected" : ""}>
            流量ベース F = Cm·Q·√P（流量調整のあるノズル）</option>
        </select>
      </div>
      <div class="field">
        <label>反動力係数 C（口径ベース）</label>
        <div class="row">
          <input class="grow" type="number" step="0.0001" inputmode="decimal"
                 data-setting="nozzleTypes.${k}.reactionCoeff" value="${v.reactionCoeff}">
          <span class="muted small">F=C·D²·P</span>
        </div>
      </div>
      <div class="field">
        <label>反動力係数 Cm（流量ベース）</label>
        <div class="row">
          <input class="grow" type="number" step="0.0001" inputmode="decimal"
                 data-setting="nozzleTypes.${k}.reactionFlowCoeff" value="${v.reactionFlowCoeff}">
          <span class="muted small">F=Cm·Q·√P</span>
        </div>
        <p class="hint">理論値 0.7454。噴霧・泡は噴流が分散するぶん実測はこれより小さくなります。</p>
      </div>
      <div class="field" style="margin-bottom:0">
        ${toggleSetting(`nozzleTypes.${k}.constantFlow`, "流量調整（段階選択）を持つ", v.constantFlow)}
      </div>
    </div>`).join("");
}

function renderMiscForm() {
  const host = $("#miscForm");
  host.innerHTML = `
    <div class="field">
      <label>ホース1本あたりの標準長</label>
      <div class="row">
        <input class="grow" type="number" step="1" inputmode="numeric"
               data-setting="hoseLength" value="${settings.hoseLength}">
        <span class="muted small">m</span>
      </div>
    </div>
    <div class="field">
      <label>ノズル流量係数 Cq（Q = Cq · D² · √P）</label>
      <div class="row">
        <input class="grow" type="number" step="0.01" inputmode="decimal"
               data-setting="flowCoeff" value="${settings.flowCoeff}">
        <span class="muted small">既定 2.00</span>
      </div>
      <p class="hint">
        検算：口径21mm・0.30MPa →
        ${f(calc.nozzleFlow(21, 0.30, settings.flowCoeff), 0)} L/min
      </p>
    </div>`;
}

function renderCrewForm() {
  const host = $("#crewForm");
  host.innerHTML = settings.crewThresholds.map((t, i) => `
    <div class="field">
      <label>${t.maxN === null ? "それ以上" : `${t.maxN} N 以下`} → ${t.crew} 名</label>
      ${t.maxN === null ? `<p class="hint">上限なし（最終区分）</p>` : `
        <div class="row">
          <input class="grow" type="number" step="10" inputmode="numeric"
                 data-setting="crewThresholds.${i}.maxN" value="${t.maxN}">
          <span class="muted small">N 以下</span>
        </div>`}
      <div class="row mt">
        <input class="grow" type="number" step="1" inputmode="numeric"
               data-setting="crewThresholds.${i}.crew" value="${t.crew}">
        <span class="muted small">名</span>
      </div>
    </div>`).join("");
}

function renderProportionerForm() {
  const host = $("#proportionerForm");
  host.innerHTML = Object.entries(settings.proportioners).map(([k, v]) => `
    <div class="field">
      <label>${esc(v.label)}</label>
      <div class="row">
        <input class="grow" type="number" step="0.05" inputmode="decimal"
               data-setting="proportioners.${k}.dP" value="${v.dP}">
        <span class="muted small">MPa</span>
      </div>
    </div>`).join("");
}

function renderProductAdmin() {
  const host = $("#productAdmin");
  const list = products.listNozzles();
  const favs = store.getFavorites();

  host.innerHTML = `
    <p class="small muted">
      収録しているのは各社が公開している数値仕様のみです。
      未検証／未掲載の項目は、手元のカタログを見ながら追記してください。
    </p>

    <details class="breakdown">
      <summary>ノズル（${list.length} 件）</summary>
      <div class="body">
        ${list.map((n) => `
          <div class="card" style="background:var(--bg);margin-bottom:8px">
            <div class="row" style="justify-content:space-between;gap:8px">
              <div class="grow">
                <strong>${esc(n.name)}${n.model ? ` ${esc(n.model)}` : ""}</strong>
                <div class="small muted">${esc(products.manufacturerName(n.mfr))}
                  ${n.verified ? "" : `<span class="badge unverified">未検証</span>`}</div>
                <div class="small muted">
                  口径 ${n.nozzleDiameterMm ?? "—"} mm／
                  定格 ${n.ratedPressureMpa ?? "—"} MPa／
                  ${n.ratedFlowLpm ?? "—"} L/min／
                  ${n.massKg ?? "—"} kg
                </div>
              </div>
              <div>
                <button class="btn ghost" style="min-height:36px;padding:2px 10px"
                        data-action="toggleFav" data-fav="${esc(n.id)}">
                  ${favs.includes(n.id) ? "★" : "☆"}
                </button>
              </div>
            </div>
            <details class="breakdown mt">
              <summary>数値を編集</summary>
              <div class="body">
                <div class="field"><label>ノズル口径 [mm]</label>
                  <input type="number" step="0.5" data-product="${esc(n.id)}.nozzleDiameterMm"
                         value="${n.nozzleDiameterMm ?? ""}"></div>
                <div class="field"><label>定格使用圧力 [MPa]</label>
                  <input type="number" step="0.05" data-product="${esc(n.id)}.ratedPressureMpa"
                         value="${n.ratedPressureMpa ?? ""}"></div>
                <div class="field"><label>定格放水量 [L/min]</label>
                  <input type="number" step="10" data-product="${esc(n.id)}.ratedFlowLpm"
                         value="${n.ratedFlowLpm ?? ""}"></div>
                <div class="field"><label>質量 [kg]</label>
                  <input type="number" step="0.05" data-product="${esc(n.id)}.massKg"
                         value="${n.massKg ?? ""}"></div>
                <div class="field"><label>流量調整の段階 [L/min]</label>
                  <input type="text" inputmode="numeric" data-product-steps="${esc(n.id)}"
                         value="${esc((n.flowStepsLpm || []).join(", "))}"
                         placeholder="例：0, 200, 360, 550">
                  <p class="hint">カンマ区切りで入力すると、放水量の「流量調整」が
                    ボタン選択になります。停止段がある場合は 0 を含めてください。</p></div>
                <button class="btn danger block" data-action="deleteNozzle" data-id="${esc(n.id)}">
                  この製品を削除
                </button>
              </div>
            </details>
          </div>`).join("")}
      </div>
    </details>

    <details class="breakdown">
      <summary>製品を新規追加</summary>
      <div class="body">
        <div class="field"><label>製品名</label><input type="text" id="np-name" placeholder="例：可変噴霧ノズル"></div>
        <div class="field"><label>型式</label><input type="text" id="np-model" placeholder="例：TS-0000"></div>
        <div class="field"><label>メーカー</label>
          <select id="np-mfr">
            ${products.getDb().manufacturers.map((m) =>
              `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join("")}
          </select>
        </div>
        <div class="field"><label>種別</label>
          <select id="np-type">
            ${Object.entries(settings.nozzleTypes).map(([k, v]) =>
              `<option value="${esc(k)}">${esc(v.label)}</option>`).join("")}
          </select>
        </div>
        <div class="field"><label>ノズル口径 [mm]</label><input type="number" step="0.5" id="np-dia"></div>
        <div class="field"><label>定格使用圧力 [MPa]</label><input type="number" step="0.05" id="np-press"></div>
        <div class="field"><label>定格放水量 [L/min]</label><input type="number" step="10" id="np-flow"></div>
        <div class="field"><label>質量 [kg]</label><input type="number" step="0.05" id="np-mass"></div>
        <button class="btn primary block" data-action="addNozzle">追加する</button>
      </div>
    </details>

    <button class="btn danger block mt" data-action="resetProducts">
      製品プリセットを同梱の初期データに戻す
    </button>`;
}

/* =====================================================================
 * イベント
 * ===================================================================== */

function switchTab(panelId) {
  state.activeTab = panelId;
  document.querySelectorAll(".tab-btn").forEach((b) =>
    b.setAttribute("aria-selected", String(b.dataset.panel === panelId)));
  document.querySelectorAll(".panel").forEach((p) =>
    p.hidden = p.id !== panelId);
  renderResultBar();
  window.scrollTo({ top: 0 });
}

function wireTabs() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.panel));
  });
}

/** クリック系イベントの委譲 */
function wireClicks() {
  document.body.addEventListener("click", (ev) => {
    /* --- ステッパー --- */
    const stepBtn = ev.target.closest(".stepper button");
    if (stepBtn) {
      const wrap = stepBtn.closest(".stepper");
      const path = wrap.dataset.stepper;
      const step = Number(wrap.dataset.step);
      const min = Number(wrap.dataset.min);
      const max = Number(wrap.dataset.max);
      const delta = Number(stepBtn.dataset.delta) * step;
      const cur = Number(getPath(path)) || 0;
      // 浮動小数点誤差の蓄積を防ぐため小数第4位で丸める
      const next = Math.min(max, Math.max(min, Math.round((cur + delta) * 10000) / 10000));
      setPath(path, next);

      // 表示だけ即座に差し替える（DOMノードは保持したままなので連打を取りこぼさない）
      const readout = wrap.querySelector(".readout");
      readout.firstChild.nodeValue = next.toFixed(Number(wrap.dataset.digits) || 0);

      afterChange({ light: true });
      return;
    }

    /* --- プリセット選択ボタン群 --- */
    const choiceBtn = ev.target.closest(".choices .choice");
    if (choiceBtn) {
      const wrap = choiceBtn.closest(".choices");
      const raw = choiceBtn.dataset.value;
      const num = Number(raw);
      setPath(wrap.dataset.choice, Number.isFinite(num) && raw.trim() !== "" ? num : raw);
      afterChange();
      return;
    }

    /* --- data-action --- */
    const act = ev.target.closest("[data-action]");
    if (!act) return;
    const a = act.dataset.action;
    const i = Number(act.dataset.index);

    switch (a) {
      case "toggleLine":
        state.lines[i].open = !state.lines[i].open;
        afterChange(); break;

      case "removeLine":
        if (confirm(`「${state.lines[i].name}」を削除します。よろしいですか？`)) {
          state.lines.splice(i, 1);
          afterChange();
        }
        break;

      case "addSegment":
        state.lines[i].segments.push({ diameter: 50, count: 2 });
        afterChange(); break;

      case "removeSegment":
        state.lines[i].segments.splice(Number(act.dataset.sub), 1);
        afterChange(); break;

      case "toggleFav":
        store.toggleFavorite(act.dataset.fav);
        afterChange(); break;

      case "toggleTeam":
        state.multi.teams[i].open = !state.multi.teams[i].open;
        afterChange(); break;

      case "removeTeam":
        if (confirm(`「${state.multi.teams[i].name}」を削除します。よろしいですか？`)) {
          state.multi.teams.splice(i, 1);
          afterChange();
        }
        break;

      case "pullFlowFromLines":
        state.source.flowLpm = Math.round(calc.calcDischarge(state.lines, settings).totalFlow);
        afterChange(); break;

      case "pullCapacityFromSource":
        state.multi.supply.capacityLpm = Math.round(state.source.flowLpm);
        afterChange(); break;

      case "applyCoeffPreset": {
        const key = act.dataset.preset;
        const p = COEFF_PRESETS[key];
        if (p && p.unsafe &&
            !confirm("この係数セットは本アプリの計算式に対して摩擦損失が"
                   + "およそ 1/18 になります。所属の基準がこの値系であることを"
                   + "確認済みの場合のみ適用してください。適用しますか？")) {
          return;
        }
        settings = store.applyCoeffPreset(key);
        afterChange(); break;
      }

      case "addNozzle": {
        const item = products.addNozzle({
          name: $("#np-name").value,
          model: $("#np-model").value,
          mfr: $("#np-mfr").value,
          type: $("#np-type").value,
          nozzleDiameterMm: $("#np-dia").value,
          ratedPressureMpa: $("#np-press").value,
          ratedFlowLpm: $("#np-flow").value,
          massKg: $("#np-mass").value
        });
        alert(`「${item.name}」を追加しました。`);
        afterChange(); break;
      }

      case "deleteNozzle":
        if (confirm("この製品プリセットを削除します。よろしいですか？")) {
          products.deleteNozzle(act.dataset.id);
          afterChange();
        }
        break;

      /* ---- 学習 ---- */
      case "startSession":
        startSession(act.dataset.mode, act.dataset.domain);
        break;

      case "endSession":
        session = null;
        renderLearn();
        window.scrollTo({ top: 0 });
        break;

      case "setConfidence":
        session.confident = act.dataset.confident === "1";
        renderSession();
        break;

      case "answer": {
        const it = session.queue[session.index];
        const raw = act.dataset.choice;
        const given = it.type === "tf" ? raw === "true" : Number(raw);
        submitAnswer(it, given, session.confident !== false);
        break;
      }

      case "answerNumeric": {
        const it = session.queue[session.index];
        const el = $("#numericAnswer");
        if (!el || el.value === "") { alert("数値を入力してください。"); return; }
        submitAnswer(it, el.value, act.dataset.confident === "1");
        break;
      }

      case "nextQuestion":
        session.index += 1;
        session.answered = null;
        session.confident = undefined;
        session.input = "";
        renderLearn();
        window.scrollTo({ top: 0 });
        break;

      case "tryIt":
        applyTryIt(act.dataset.item);
        break;

      case "resetLearning":
        if (confirm("学習の進捗（復習スケジュール・較正の記録）をすべて消去します。よろしいですか？")) {
          learning = srs.initProgress();
          persistLearning();
          session = null;
          renderLearn();
        }
        break;

      case "resetProducts":
        if (confirm("製品プリセットを同梱の初期データに戻します。"
                  + "追加・編集した内容は失われます。よろしいですか？")) {
          products.resetProducts().then(afterChange);
        }
        break;
    }
  });
}

/** 入力系イベントの委譲（change＝フォーカスが外れたとき） */
function wireInputs() {
  document.body.addEventListener("change", (ev) => {
    const t = ev.target;

    if (t.matches("[data-toggle]")) {
      setPath(t.dataset.toggle, t.checked);
      afterChange();
      return;
    }

    if (t.matches("[data-input]")) {
      const path = t.dataset.input;
      let v = t.value;
      if (t.type === "number") v = v === "" ? "" : Number(v);
      setPath(path, v);
      // プリセット選択時はノズル諸元を反映する
      if (t.dataset.action === "applyPreset") applyNozzlePreset(Number(t.dataset.index));
      afterChange();
      return;
    }

    if (t.matches("[data-setting]")) {
      const v = t.value === "" ? null : Number(t.value);
      setSettingPath(t.dataset.setting, v);
      commitSettings();
      afterChange();
      return;
    }

    // 文字列の設定（反動力の算出方法など）
    if (t.matches("[data-setting-str]")) {
      setSettingPath(t.dataset.settingStr, t.value);
      commitSettings();
      afterChange();
      return;
    }

    // 真偽値の設定（流量調整の有無など）
    if (t.matches("[data-setting-bool]")) {
      setSettingPath(t.dataset.settingBool, t.checked);
      commitSettings();
      afterChange();
      return;
    }

    if (t.matches("[data-product]")) {
      const [id, field] = t.dataset.product.split(".");
      products.updateNozzle(id, { [field]: t.value });
      afterChange();
      return;
    }

    // 流量調整の段階（カンマ区切り）
    if (t.matches("[data-product-steps]")) {
      const steps = t.value
        .split(/[,、\s]+/)
        .map((x) => Number(x))
        .filter((x) => Number.isFinite(x) && x >= 0)
        .sort((a, b) => a - b);
      products.updateNozzle(t.dataset.productSteps, { flowStepsLpm: steps });
      afterChange();
      return;
    }
  });
}

/** 設定を保存し、「初期値使用中」表示を解除する */
function commitSettings() {
  settings = store.updateSettings({ ...settings, usingFactoryCoefficients: false });
}

function setSettingPath(path, value) {
  const keys = path.split(".");
  const last = keys.pop();
  const target = keys.reduce((o, k) => o[k], settings);
  target[last] = value;
}

/** 選択したプリセットの数値を放水線へ反映する */
function applyNozzlePreset(i) {
  const line = state.lines[i];
  if (!line || !line.presetId) return;
  const n = products.findNozzle(line.presetId);
  if (!n) return;
  if (n.type) line.nozzleType = n.type;
  if (n.nozzleDiameterMm) line.nozzleDiameter = n.nozzleDiameterMm;
  if (n.ratedPressureMpa) line.tipPressureOverride = n.ratedPressureMpa;

  if (Array.isArray(n.flowStepsLpm) && n.flowStepsLpm.length) {
    // 流量調整を持つノズルは段階選択モードにし、最大段を初期選択にする
    line.flowMode = "steps";
    line.flowStepLpm = Math.max(...n.flowStepsLpm);
  } else if (n.ratedFlowLpm) {
    line.flowMode = "manual";
    line.flowManual = n.ratedFlowLpm;
  }
}

let formRenderTimer = null;

/**
 * 状態変更後の反映。
 * @param {object} opts light=true のときは入力フォームを作り直さず、
 *   結果表示だけを即時更新し、フォームの再描画は少し遅らせる。
 *   （ステッパー連打中にDOMが差し替わってタップを落とさないため）
 */
function afterChange(opts = {}) {
  // 中継ホース本数の自動追従
  if (state.source.relayAuto) {
    state.source.relayCount =
      calc.hoseCountFromDistance(state.source.distanceM, settings.hoseLength);
  }
  persist();

  if (!opts.light) {
    clearTimeout(formRenderTimer);
    renderAll();
    return;
  }

  renderResultsOnly();
  clearTimeout(formRenderTimer);
  formRenderTimer = setTimeout(() => {
    // 文字入力中はフォーカスが飛ぶため再描画を先送りする
    const a = document.activeElement;
    if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA") && a.type !== "checkbox") {
      formRenderTimer = setTimeout(() => renderAll(), 600);
      return;
    }
    renderAll();
  }, 350);
}

/* ---------- 設定画面のその他ボタン ---------- */

function wireSettingsButtons() {
  $("#addLineBtn").addEventListener("click", () => {
    state.lines.forEach((l) => (l.open = false));
    state.lines.push(newLine(state.lines.length + 1));
    afterChange();
  });

  $("#clearLinesBtn").addEventListener("click", () => {
    if (!confirm("放水線の入力内容をすべてリセットします。よろしいですか？")) return;
    state.lines = [newLine(1)];
    afterChange();
  });

  $("#addTeamBlankBtn").addEventListener("click", () => {
    addTeam({ name: `第${state.multi.teams.length + 1}小隊`, flowLpm: 400, pressureMpa: 0.6 });
  });

  $("#addTeamFromLinesBtn").addEventListener("click", () => {
    const r = calc.calcDischarge(state.lines, settings);
    if (!r.lines.length) { alert("放水側に計算済みの放水線がありません。"); return; }
    r.lines.forEach((L) => addTeam({
      name: L.name,
      flowLpm: Math.round(L.flowLpm),
      pressureMpa: Math.round(L.effectivePumpPressure * 100) / 100
    }, false));
    switchTab("panel-multi");
    afterChange();
  });

  $("#clearTroubleFilterBtn").addEventListener("click", () => {
    state.trouble = { compound: "", pressure: "" };
    afterChange();
  });

  $("#resetSettingsBtn").addEventListener("click", () => {
    if (!confirm("係数・しきい値をすべて初期値に戻します。よろしいですか？")) return;
    settings = store.resetSettings();
    afterChange();
  });

  $("#clearAllBtn").addEventListener("click", () => {
    if (!confirm("保存されている設定・入力内容・製品プリセットをすべて消去します。"
                + "この操作は元に戻せません。よろしいですか？")) return;
    if (!confirm("本当に全消去してよろしいですか？")) return;
    store.clearAll();
    location.reload();
  });

  $("#exportBtn").addEventListener("click", () => {
    const area = $("#exportArea");
    area.innerHTML = `<textarea rows="12" readonly>${
      esc(JSON.stringify({ settings, inputs: state }, null, 2))}</textarea>
      <p class="hint">長押しで全選択してコピーできます。</p>`;
  });
}

function addTeam(data, rerender = true) {
  state.multi.teams.push({
    id: `team-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    name: data.name,
    flowLpm: data.flowLpm,
    pressureMpa: data.pressureMpa,
    priority: state.multi.teams.length + 1,
    throttleLpm: 0,
    open: true
  });
  if (rerender) afterChange();
}

/* =====================================================================
 * 初期化
 * ===================================================================== */

export async function init() {
  settings = store.getSettings();
  await products.loadProducts();

  // 学習状況。保存形式が壊れていても起動を止めない
  const savedLearning = store.getLearning();
  learning = (savedLearning && savedLearning.items)
    ? savedLearning
    : srs.initProgress();

  const saved = store.getInputs();
  state = saved && Array.isArray(saved.lines) && saved.lines.length
    ? { ...defaultState(), ...saved }
    : defaultState();

  // 保存データが古い形でも壊れないよう最低限の補正
  state.lines.forEach((l) => {
    if (!Array.isArray(l.segments) || !l.segments.length) l.segments = [{ diameter: 65, count: 3 }];
    if (!l.foam) l.foam = defaultState().lines[0].foam;
  });
  if (!state.multi) state.multi = defaultState().multi;
  if (!state.source) state.source = defaultState().source;
  if (!state.trouble) state.trouble = defaultState().trouble;

  // 選択肢から外れた旧値（例：消火栓口径 65mm）が保存されていると
  // どのボタンも選択されていない状態になるため既定値へ寄せる
  if (!HYDRANT_DIAMETERS.includes(Number(state.source.hydrantDiameter))) {
    state.source.hydrantDiameter = DEFAULT_HYDRANT_DIAMETER;
  }

  wireTabs();
  wireClicks();
  wireInputs();
  wireSettingsButtons();

  switchTab(state.activeTab || "panel-discharge");
  renderAll();
}
