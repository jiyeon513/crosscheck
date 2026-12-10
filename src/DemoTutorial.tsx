// The short guide a demo guest sees when they first enter the demo room.

const STEPS = [
  {
    icon: "team",
    title: "Team chat",
    text: "Talk with your teammates on the left. Minsu and Taeho are demo bots with a short script.",
  },
  {
    icon: "agent",
    title: "Your Personal Agent",
    text: "Only you see the chat on the right. Think out loud there; it helps you turn rough thoughts into a message for the team.",
  },
  {
    icon: "mod",
    title: "Moderator",
    text: "It listens to the team chat. When the team decides something, it checks that everyone reads it the same way.",
  },
] as const;

export function DemoTutorial({ topic, onClose }: { topic: string; onClose: () => void }) {
  return (
    <div className="demo-overlay" role="dialog" aria-modal="true" aria-labelledby="demo-title">
      <div className="demo-card">
        <p className="demo-kicker">Demo · about 5 minutes</p>
        <h2 id="demo-title">{topic || "Idea meeting"}</h2>
        <p className="demo-lead">
          Your team is planning an app for the campus cafeteria. Share your ideas and decide together what the first
          version should do.
        </p>
        <ol className="demo-steps">
          {STEPS.map((step, index) => (
            <li key={step.title}>
              <span className={`demo-step-icon ${step.icon}`} aria-hidden="true">
                {index + 1}
              </span>
              <span>
                <strong>{step.title}</strong>
                <span>{step.text}</span>
              </span>
            </li>
          ))}
        </ol>
        <button className="btn primary block" type="button" onClick={onClose} autoFocus>
          Start the meeting
        </button>
      </div>
    </div>
  );
}
