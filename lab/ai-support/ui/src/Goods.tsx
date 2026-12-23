import { type Product, type Ticket, money } from "./api";
export function Art({ sku }: { sku: string }) {
  const tone: Record<string, string> = {
    audio: "#efede6",
    coffee: "#f2e5d7",
    cup: "#dfece5",
    camera: "#e6e8ef",
    cream: "#f9e8e6",
    bag: "#f2e6d7",
  };
  return (
    <svg
      className="art"
      viewBox="0 0 100 100"
      aria-hidden
      style={{ background: tone[sku] }}
    >
      <ellipse cx="52" cy="87" rx="27" ry="4" fill="#302711" opacity=".08" />
      {sku === "audio" ? (
        <g transform="rotate(-19 50 48)">
          <path
            d="M16 58V44a34 34 0 0 1 68 0v14"
            stroke="#827e73"
            strokeWidth="7"
            fill="none"
          />
          <path
            d="M16 45a34 34 0 0 1 68 0"
            stroke="#faf9f4"
            strokeWidth="10"
            fill="none"
          />
          {[0, 1].map((i) => (
            <g key={i} transform={i ? "translate(100) scale(-1 1)" : ""}>
              <g transform="rotate(-15 22 62)">
                <rect
                  x="17"
                  y="43"
                  width="19"
                  height="40"
                  rx="9"
                  fill="#b2ac9f"
                />
                <rect
                  x="12"
                  y="42"
                  width="17"
                  height="40"
                  rx="8"
                  fill="#fffef9"
                />
                <rect
                  x="7"
                  y="46"
                  width="15"
                  height="32"
                  rx="7"
                  fill="#d3cfc5"
                />
                <path
                  d="M11 54v12"
                  stroke="#e7e2d9"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
              </g>
            </g>
          ))}
        </g>
      ) : sku === "camera" ? (
        <g transform="rotate(-9 50 55)">
          <rect x="9" y="29" width="82" height="50" rx="10" fill="#333d4a" />
          <path d="M36 30l6-10h19l7 10" fill="#505d70" />
          <circle
            cx="54"
            cy="54"
            r="23"
            stroke="#8994a7"
            strokeWidth="3"
            fill="#121f29"
          />
          <circle cx="54" cy="54" r="11" fill="#395263" />
          <circle cx="49" cy="50" r="5" fill="#94acbd" />
          <rect x="17" y="36" width="12" height="6" rx="2" fill="white" />
        </g>
      ) : sku === "bag" ? (
        <g>
          <rect
            x="41"
            y="12"
            width="18"
            height="17"
            rx="7"
            stroke="#855433"
            fill="none"
            strokeWidth="4"
          />
          <rect x="21" y="20" width="58" height="65" rx="17" fill="#bc8654" />
          <rect x="28" y="51" width="44" height="26" rx="6" fill="#d9a572" />
          <path d="M29 58h42" stroke="#915b37" strokeWidth="2" />
          <rect x="44" y="32" width="12" height="11" rx="2" fill="#ffefd4" />
        </g>
      ) : (
        <g transform="rotate(9 50 50)">
          <rect
            x="30"
            y="19"
            width="40"
            height="67"
            rx="9"
            fill={
              sku === "cup"
                ? "#448477"
                : sku === "cream"
                  ? "#f7bfae"
                  : "#995b37"
            }
          />
          <rect
            x="30"
            y="13"
            width="40"
            height="17"
            rx="6"
            fill={sku === "cup" ? "#244f47" : "#fffaf0"}
          />
          <rect x="39" y="42" width="22" height="22" rx="4" fill="#fcf4e4" />
          <path d="M44 53h12" stroke="#83613a" strokeWidth="3" />
        </g>
      )}
    </svg>
  );
}
export function Goods({ item, t }: { item: Product; t: Ticket }) {
  return (
    <div className="goods">
      <Art sku={item.id} />
      <div>
        <strong>{item.name}</strong>
        <small>{item.spec}</small>
        <b>{money(t.cents)}</b>
      </div>
    </div>
  );
}
