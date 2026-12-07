import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";

const storageKey = "crosscheck.chatSplit.v1";
const defaultSplit = 56;
const stackedQuery = "(max-width: 980px)";

function initialSplit() {
  try {
    const saved = localStorage.getItem(storageKey);
    const value = Number(saved);
    if (saved && Number.isFinite(value) && value >= 0 && value <= 100) return value;
  } catch { /* Storage is optional. */ }
  return defaultSplit;
}

export function ChatWorkspace({ team, log, children }: { team: ReactNode; log: ReactNode; children: ReactNode }) {
  const [split, setSplit] = useState(initialSplit);
  const [stacked, setStacked] = useState(() => matchMedia(stackedQuery).matches);
  const workspace = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; start: number; split: number; travel: number; vertical: boolean } | null>(null);

  useEffect(() => {
    const media = matchMedia(stackedQuery);
    const update = () => setStacked(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  function adjust(value: number, remember = false) {
    const next = Math.min(100, Math.max(0, value));
    setSplit(next);
    if (remember) {
      try { localStorage.setItem(storageKey, String(next)); } catch { /* Storage is optional. */ }
    }
  }

  function moveDivider(event: PointerEvent, remember = false) {
    const movement = drag.current;
    if (!movement || movement.pointer !== event.pointerId) return;
    const offset = (movement.vertical ? event.clientY : event.clientX) - movement.start;
    adjust(movement.split + offset * 100 / movement.travel, remember);
  }

  return (
    <div className="workspace" ref={workspace} style={{ "--team-share": split / 100, "--agent-share": 1 - split / 100 } as CSSProperties}>
      {team}
      {log}
      <div className="chat-divider" role="separator" tabIndex={0} aria-label="Resize team and personal chats"
        aria-controls="team-chat-panel personal-chat-panel" aria-orientation={stacked ? "horizontal" : "vertical"}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(split)}
        aria-valuetext={`${Math.round(split)}% of adjustable space for team conversation`}
        title="Drag to resize · Double-click to reset"
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0 || !workspace.current) return;
          const style = getComputedStyle(workspace.current);
          const size = stacked ? "height" : "width";
          const panes = workspace.current.querySelectorAll<HTMLElement>(":scope > .chat-panel");
          const total = Array.from(panes).reduce((sum, pane) => sum + pane.getBoundingClientRect()[size], 0);
          const travel = total - parseFloat(style.getPropertyValue("--team-min")) - parseFloat(style.getPropertyValue("--agent-min"));
          if (travel <= 0) return;
          drag.current = { pointer: event.pointerId, start: stacked ? event.clientY : event.clientX, split, travel, vertical: stacked };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => moveDivider(event)}
        onPointerUp={event => moveDivider(event, true)}
        onPointerCancel={() => { if (drag.current) setSplit(drag.current.split); }}
        onLostPointerCapture={() => { drag.current = null; }}
        onDoubleClick={() => adjust(defaultSplit, true)}
        onKeyDown={event => {
          let next;
          if (event.key === (stacked ? "ArrowUp" : "ArrowLeft")) next = split - 5;
          else if (event.key === (stacked ? "ArrowDown" : "ArrowRight")) next = split + 5;
          else if (event.key === "Home") next = 0;
          else if (event.key === "End") next = 100;
          else return;
          event.preventDefault();
          adjust(next, true);
        }}
      />
      {children}
    </div>
  );
}
