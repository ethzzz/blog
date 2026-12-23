import { writeFileSync } from "node:fs";
const cities = [
  ["华东", "上海"],
  ["华东", "杭州"],
  ["华南", "深圳"],
  ["华南", "广州"],
  ["华北", "北京"],
  ["华北", "天津"],
  ["西南", "成都"],
  ["西南", "重庆"],
  ["华中", "武汉"],
  ["华中", "长沙"],
];
const goods = [
  ["数码", 699],
  ["家居", 246],
  ["美妆", 159],
  ["服饰", 219],
  ["食品", 78],
];
const channels = ["小程序", "App", "直播", "网页"];
for (const [shop, base] of [
  ["mall", 20261222],
  ["outlet", 20260618],
]) {
  let seed = base;
  const rand = () =>
    (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  const rows = [
    "id,paid_day,region,city,category,channel,amount_cents,refunded",
  ];
  for (let d = 0; d < 180; d++) {
    const date = new Date(Date.UTC(2026, 11, 22 - 179 + d))
      .toISOString()
      .slice(0, 10);
    const traffic =
      0.85 +
      (0.22 * d) / 180 +
      0.2 * Math.cos((d * 2 * Math.PI) / 7) +
      rand() * 0.24;
    for (const [region, city] of cities) {
      const event = d >= 150 && shop === "mall";
      const demand = event
        ? ({ 深圳: 0.35, 成都: 0.52, 北京: 0.71 }[city] ?? 1.25)
        : 1;
      const count = Math.round(
        traffic * demand * (shop === "mall" ? 12 : 7) * (0.7 + rand() * 0.65),
      );
      for (let j = 0; j < count; j++) {
        const [category, price] = goods[Math.floor(rand() * goods.length)];
        const channel = channels[Math.floor(rand() * channels.length)];
        const amount = Math.round(
          price *
            100 *
            (0.6 + rand() * 0.9) *
            (event && city === "北京" ? 0.66 : 1),
        );
        rows.push(
          [
            rows.length,
            date,
            region,
            city,
            category,
            channel,
            amount,
            rand() < (event && city === "成都" ? 0.18 : 0.054) ? 1 : 0,
          ].join(","),
        );
      }
    }
  }
  writeFileSync(
    new URL(shop + ".csv", import.meta.url),
    rows.join("\n") + "\n",
  );
  console.log(shop, rows.length - 1);
}
