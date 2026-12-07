import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

/** Each scrollport follows new entries until its reader scrolls away from the bottom. */
export function ChatThread({ thread, incomingIds, children }: {
  thread: RefObject<HTMLDivElement | null>;
  incomingIds: readonly string[];
  children: ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const read = useRef(new Set<string>());
  const [unread, setUnread] = useState(0);

  useLayoutEffect(() => {
    if (following.current) {
      read.current = new Set(incomingIds);
      if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
    } else {
      setUnread(incomingIds.filter(id => !read.current.has(id)).length);
    }
  }, [incomingIds, thread]);

  useLayoutEffect(() => {
    const viewport = thread.current;
    if (!viewport || !content.current) return;
    // Typing bubbles, loaded images and pane resizing can change height without adding a message.
    const resize = new ResizeObserver(() => {
      if (following.current) viewport.scrollTop = viewport.scrollHeight;
    });
    resize.observe(viewport);
    resize.observe(content.current);
    return () => resize.disconnect();
  }, [thread]);

  function markRead() {
    following.current = true;
    read.current = new Set(incomingIds);
    setUnread(0);
  }

  return (
    <div className="chat-thread-frame">
      <div className="thread" tabIndex={-1} ref={thread} onScroll={event => {
        const el = event.currentTarget;
        if (el.scrollHeight - el.clientHeight - el.scrollTop > 4) following.current = false;
        else if (!following.current) markRead();
      }}>
        <div className="chat-thread-content" ref={content}>{children}</div>
      </div>
      {unread > 0 && (
        <button type="button" className="jump-unread" onClick={() => {
          markRead();
          thread.current?.focus({ preventScroll: true });
          if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
        }}>
          {unread} new {unread === 1 ? "message" : "messages"} <span aria-hidden="true">↓</span>
        </button>
      )}
    </div>
  );
}
