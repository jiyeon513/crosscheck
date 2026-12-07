import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

type ChatItem = { id: string; clientId?: string; author?: string };

export function newSendId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function bubbleKey(item: ChatItem) {
  return item.clientId ? `${item.author ?? ""}/${item.clientId}` : item.id;
}

/** Show the sender's bubble immediately and keep its DOM node when the server echoes it. */
export function useOutgoingChat<T extends ChatItem>(roomId: string, saved: T[]) {
  const [pending, setPending] = useState<{ room: string; item: T }[]>([]);
  const thread = useRef<HTMLDivElement>(null);
  const nextPop = useRef<string | null>(null);
  const savedKeys = useMemo(() => new Set(saved.map(bubbleKey)), [saved]);
  const waiting = pending.filter(p => p.room === roomId && !savedKeys.has(bubbleKey(p.item)));

  useEffect(() => {
    setPending(current => {
      const remaining = current.filter(p => p.room === roomId && !savedKeys.has(bubbleKey(p.item)));
      return remaining.length === current.length ? current : remaining;
    });
  }, [roomId, savedKeys]);

  useLayoutEffect(() => {
    const id = nextPop.current;
    if (!id) return;
    nextPop.current = null;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const bubble = thread.current?.querySelector<HTMLElement>(`[data-send-id="${id}"]`);
    bubble?.animate([
      { transform: "translate(10px, 32px) scale(.78, .73)", opacity: 0.3 },
      { transform: "translate(0, -3px) scale(1.025, 1.04)", opacity: 1, offset: 0.56 },
      { transform: "translate(0, 1px) scale(.995, .985)", offset: 0.8 },
      { transform: "none", opacity: 1 },
    ], { id: "send-pop", duration: 370, easing: "ease-out" });
  }, [pending]);

  function enqueue(item: T & { clientId: string }) {
    nextPop.current = item.clientId;
    setPending(current => [...current, { room: roomId, item }]);
  }

  function reject(clientId: string) {
    setPending(current => current.filter(p => p.item.clientId !== clientId));
  }

  return { thread, messages: waiting.length ? [...saved, ...waiting.map(p => p.item)] : saved, enqueue, reject };
}
