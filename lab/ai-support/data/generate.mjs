import { readFileSync, writeFileSync } from "node:fs";
const file = (name) => new URL(name, import.meta.url);
const sample = readFileSync(file("sample.csv"), "utf8")
  .trim()
  .split(/\r?\n/)
  .slice(1)
  .map((row) => row.split(","));
const products = [
  [
    "audio",
    "云朵 Pro 降噪耳机",
    "雾灰白 · 头戴式",
    "支持双设备连接，关闭降噪续航约 50 小时。长按电源键 5 秒进入配对。",
  ],
  [
    "cup",
    "山野随行保温杯",
    "森林绿 · 480 ml",
    "内胆为 316 不锈钢，杯盖可拆洗。建议手洗，不能放入微波炉。",
  ],
  [
    "bag",
    "漫游轻量双肩包",
    "砂岩棕 · 16 L",
    "采用防泼水面料，独立隔层可装 14 英寸笔记本。",
  ],
  [
    "cream",
    "晨露保湿乳",
    "清润型 · 120 ml",
    "按压泵头设计，未拆封保质期三年。",
  ],
  [
    "coffee",
    "日晒挂耳咖啡",
    "中度烘焙 · 12 包",
    "独立充氮包装，每包 10 克，建议以 150 毫升热水冲泡。",
  ],
  [
    "camera",
    "拾光随身相机",
    "岩黑 · 标准版",
    "配有 32 GB 存储卡和 USB-C 充电线，支持手机传图。",
  ],
].map(([id, name, spec, description]) => ({ id, name, spec, description }));
const names = ["林夏", "陈清", "周小雨", "徐南", "宋一", "许宁"];
const members = names.map((name, i) => ({
  id: "B0" + (i + 1),
  name,
  level: ["金卡会员", "新会员", "银卡会员"][i % 3],
}));
const tickets = sample.map(
  ([no, date, , city, , channel, amount, refunded], i) => {
    const sku = [
      [0, 1, 2, 4],
      [5, 3, 0, 1],
      [2, 1, 5, 4],
      [3, 0, 1, 2],
      [4, 1, 3, 5],
      [0, 2, 1, 4],
    ][Math.floor(i / 4)][i % 4];
    const item = products[sku];
    const days = Math.round(
      (Date.parse("2026-12-22") - Date.parse(date)) / 86400000,
    );
    const delivered = days >= 4,
      shipping = days >= 1;
    const track = [date + " 09:20  商家已确认付款"];
    if (shipping)
      track.push(
        date + " 17:10  杭州仓已发货",
        "2026-12-" +
          String(Number(date.slice(-2)) + 1).padStart(2, "0") +
          " 08:16  已到达" +
          city +
          "转运中心",
      );
    if (delivered)
      track.push(
        "2026-12-" +
          String(Number(date.slice(-2)) + 2).padStart(2, "0") +
          " 14:30  已签收",
      );
    const stage = delivered ? "已签收" : shipping ? "运输中" : "待发货";
    const messages = [];
    const add = (who, text) =>
      messages.push({
        who,
        text,
        at: "2026-12-22T03:0" + messages.length + ":00Z",
      });
    const done = refunded === "1";
    const ticket = {
      id: "QJ" + no,
      buyer: members[Math.floor(i / 4)].id,
      sku: item.id,
      city,
      date,
      channel,
      cents: +amount,
      days,
      stage,
      track,
      mode: "bot",
      refund: done ? "paid" : "none",
      reason: done ? "物流异常" : "",
      rating: 0,
      messages,
    };
    if (done) {
      ticket.mode = "closed";
      ticket.rating = 5;
      add("buyer", "物流异常申请退款");
      add("system", "售后已完成，模拟退款已到账。");
    } else if (i === 4 || i === 8 || i === 12 || i === 16) {
      add(
        "buyer",
        [
          "",
          "相机怎么传图？",
          "能帮我看看售后进度吗？",
          "请问保湿乳能退吗？",
          "咖啡怎么冲泡？",
        ][i / 4],
      );
      if (i === 16) {
        ticket.mode = "closed";
        ticket.rating = 4;
        add("agent", item.description);
      } else {
        ticket.mode = i === 4 ? "human" : "waiting";
        add("system", "已请求人工客服");
      }
      if (i === 8) {
        ticket.refund = "pending";
        ticket.reason = "商品有破损";
        add("system", "已提交退款，等待审核。");
      }
    }
    return ticket;
  },
);
const seed = {
  members,
  products,
  tickets,
  days: 7,
  enabled: true,
  policy:
    "申请退款需买家确认，并由客服或管理员审核。演练仅模拟原路退款，不实际扣款。",
  revision: 0,
};
writeFileSync(file("seed.json"), JSON.stringify(seed, null, 2) + "\n");
console.log(
  tickets.length,
  tickets.slice(0, 4).map((t) => [t.id, t.stage, t.cents]),
);
