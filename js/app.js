/* =====================================================================
 * app.js  —  エントリポイント
 *   - Service Worker を登録して完全オフライン動作を確立する
 *   - UI を初期化する
 * ===================================================================== */

import { init } from "./ui.js";

const swStatus = document.getElementById("swStatus");

function setSwStatus(text) {
  if (swStatus) swStatus.textContent = text;
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    setSwStatus("この環境では Service Worker が使えないため、オフライン動作は保証されません。");
    return;
  }
  try {
    const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    setSwStatus("オフライン対応：有効（アセットをキャッシュ済み）");

    // 新しい版が用意できたら知らせる（現場での自動再読み込みは避ける）
    reg.addEventListener("updatefound", () => {
      const sw = reg.installing;
      if (!sw) return;
      sw.addEventListener("statechange", () => {
        if (sw.state === "installed" && navigator.serviceWorker.controller) {
          setSwStatus("新しい版が利用できます。アプリを閉じて開き直すと更新されます。");
        }
      });
    });
  } catch (e) {
    console.warn("Service Worker の登録に失敗しました。", e);
    setSwStatus("オフライン対応：登録に失敗しました（" + e.message + "）");
  }
}

async function main() {
  try {
    await init();
  } catch (e) {
    console.error(e);
    document.body.insertAdjacentHTML("afterbegin",
      `<div class="notice danger" style="margin:12px">
         起動に失敗しました：${e.message}<br>
         設定タブの「保存データを全消去」で復旧できる場合があります。
       </div>`);
  }
  registerServiceWorker();
}

main();
