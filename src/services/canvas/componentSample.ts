/**
 * canvas/componentSample.ts — 组件库的「填入样例」内容（画布交互重构 · 批 2）。
 *
 * 单独成文件而不是塞进面板组件：一是它足有几十行，混在 JSX 里读起来碍事；二是解析器的
 * 测试直接拿它当输入——样例本身就是这份契约最完整的一个正例，两边共用一份不会走散。
 *
 * 内容原样搬自交互 demo（产品重构/demo/画布交互重构-demo.html），不改一个字：
 * 它是产品评审时点头认过的那一版观感。
 */
export const SAMPLE_COMPONENT = `<!--@component
{
  "name": "旅行行程",
  "height": 220,
  "fields": [
    { "key": "date", "label": "日期", "default": "Sun, 2 Feb 2025" },
    { "key": "time", "label": "起飞时间", "default": "20:40" },
    { "key": "passengers", "label": "乘客数", "default": "8" },
    { "key": "fromCity", "label": "出发城市", "default": "Dubai" },
    { "key": "fromAirport", "label": "出发机场", "default": "Dubai International Airport" },
    { "key": "toCity", "label": "到达城市", "default": "Amsterdam" },
    { "key": "toAirport", "label": "到达机场", "default": "Amsterdam Schiphol Airport" }
  ]
}
-->
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: "PingFang SC", -apple-system, sans-serif; color: #1c2230; padding: 14px 16px; }
  .date { font-size: 15px; font-weight: 700; margin-bottom: 8px; }
  .chips { display: flex; gap: 6px; margin-bottom: 14px; }
  .chip { border: 1px solid #e3e6ee; border-radius: 999px; padding: 3px 10px; font-size: 12px; color: #5a6272; }
  .leg { display: grid; grid-template-columns: 20px 1fr; column-gap: 10px; align-items: center; }
  .dot { width: 15px; height: 15px; border-radius: 50%; border: 2px dashed #9aa1b0; justify-self: center; }
  .dot.to { border-style: solid; border-color: #1c2230; display: grid; place-items: center; font-size: 9px; }
  .line { width: 0; border-left: 2px dashed #9aa1b0; height: 28px; justify-self: center; position: relative; }
  .plane { position: absolute; left: -8px; top: 7px; font-size: 11px; background: #fff; }
  .city { font-size: 14px; font-weight: 600; }
  .airport { font-size: 12px; color: #9aa1b0; line-height: 1.3; }
</style>
<div class="date" id="date"></div>
<div class="chips">
  <span class="chip">&#9992; <span id="time"></span></span>
  <span class="chip">&#128101; <span id="passengers"></span> passengers</span>
</div>
<div class="leg">
  <div class="dot"></div>
  <div><div class="city" id="fromCity"></div><div class="airport" id="fromAirport"></div></div>
  <div class="line"><span class="plane">&#9992;</span></div>
  <div></div>
  <div class="dot to">&#8599;</div>
  <div><div class="city" id="toCity"></div><div class="airport" id="toAirport"></div></div>
</div>
<script>
  var d = window.DATA || {};
  for (var k in d) { var el = document.getElementById(k); if (el) el.textContent = d[k]; }
</script>`;
