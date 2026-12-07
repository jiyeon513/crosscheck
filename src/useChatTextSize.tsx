import { useState, type CSSProperties } from "react";

const sizes = [85, 100, 115, 130, 150];

export function useChatTextSize(panel: "team" | "agent") {
  const key = `crosscheck.textSize.${panel}`;
  const label = panel === "team" ? "Team conversation" : "Personal Agent";
  const [percent, setPercent] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(key));
      if (sizes.includes(saved)) return saved;
    } catch { /* Browser preferences are optional. */ }
    return 100;
  });

  function change(next: number) {
    setPercent(next);
    try { localStorage.setItem(key, String(next)); } catch { /* Still applies to this session. */ }
  }

  const index = sizes.indexOf(percent);
  const controls = (
    <div className="chat-text-size" role="group" aria-label={`${label} text size`}>
      <button type="button" aria-label={`Decrease ${label} text size`} title={`Smaller text (${percent}%)`}
        disabled={index === 0} onClick={() => change(sizes[index - 1])}>A−</button>
      <button type="button" aria-label={`Increase ${label} text size`} title={`Larger text (${percent}%)`}
        disabled={index === sizes.length - 1} onClick={() => change(sizes[index + 1])}>A+</button>
      <output className="sr-only">{label} text size {percent}%</output>
    </div>
  );
  return { percent, controls, style: { "--chat-scale": percent / 100 } as CSSProperties };
}
