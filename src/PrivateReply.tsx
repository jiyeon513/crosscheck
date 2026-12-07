const sentences = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "sentence" }) : null;

/** Use the original words for both parts so old replies and translations can be read in full. */
export function ReplyText({ text }: { text: string }) {
  const firstLine = text.trimStart().split(/\r?\n/, 1)[0];
  const firstSentence = sentences?.segment(firstLine).containing(0)?.segment ?? firstLine;
  const lead = firstSentence.trimEnd();
  const rest = text.trimStart().slice(firstSentence.length).trimStart();
  return (
    <>
      <p className="private-lead">{lead}</p>
      {rest && <details className="reply-detail">
        <summary>{/[가-힣]/u.test(text) ? "자세히 보기" : "Read more"}</summary>
        <p>{rest}</p>
      </details>}
    </>
  );
}
