// The step guide shown above the chat in a demo room. Each step is read from the room itself, so it moves on
// when the guest has done it.
import type { RoomView } from "./api";

type Step = { title: string; hint: string; done: boolean };

export function demoSteps(view: RoomView | null, bots: string[], logOpened: boolean): Step[] {
  const me = view?.me ?? "";
  const logged = (view?.log.length ?? 0) > 0;
  const toldAgent = Boolean(view?.private.some((item) => item.type === "user"));
  const shared = Boolean(view?.group.some((line) => line.kind === "user" && !bots.includes(line.author) && (line.author === me || line.anonymous)));
  const checked = Boolean(view?.agreement) || logged;
  const answered = logged || Boolean(
    view?.private.some((item) => item.type === "card" && item.card.kind === "understanding_check" && (item.card.status === "answered" || Boolean(item.card.answer))),
  );
  const thread = view?.table.at(-1);
  const tableHint = !thread
    ? "Waiting for everyone's answers. The Moderator compares them without names."
    : thread.status === "offered"
      ? "Your teammates read it differently. Press \"Let the agents try a compromise\" in the team chat."
      : thread.vote?.status === "open" && thread.vote.mine === null
        ? "The agents found a compromise. Tap OK if it works for you."
        : thread.status === "talking"
          ? "The agents are talking it over without names. Your agent may ask you a quick question in your window."
          : "Waiting for everyone to tap OK.";
  return [
    {
      title: "Talk to your Personal Agent",
      hint: "Tell your agent a rough idea on the right, e.g. \"The lunch line is way too long. What could an app do?\"",
      done: toldAgent,
    },
    {
      title: "Share it with the team",
      hint: "Open the draft your agent made and press \"Share to team\", or type your idea in the team chat.",
      done: shared,
    },
    {
      title: "Answer the agreement check",
      hint: checked
        ? "The Moderator opened a vote. Answer it in your Personal Agent window."
        : "Your teammates are reading your idea. When the team agrees, the Moderator opens a vote.",
      done: answered,
    },
    { title: "Find a compromise", hint: tableHint, done: logged },
    {
      title: "See the decision log",
      hint: "Everyone agreed. Open \"Decision log\" to see what the team decided.",
      done: logged && logOpened,
    },
  ];
}

export function DemoGuide({ view, bots, logOpened }: { view: RoomView | null; bots: string[]; logOpened: boolean }) {
  const steps = demoSteps(view, bots, logOpened);
  // A step the guest skipped (for example sharing without asking the agent) does not hold the guide back.
  const lastDone = steps.map((step) => step.done).lastIndexOf(true);
  const current = lastDone + 1 < steps.length ? lastDone + 1 : -1;
  const finished = current === -1;
  return (
    <section className="demo-guide" aria-label="Demo steps">
      <ol>
        {steps.map((step, index) => (
          <li key={step.title} className={step.done || index < current ? "done" : index === current ? "on" : ""}>
            <span className="demo-guide-dot" aria-hidden="true">
              {step.done || index < current ? "✓" : index + 1}
            </span>
            {step.title}
          </li>
        ))}
      </ol>
      <p>{finished ? "That's the whole flow: ideas, honest answers, and one decision everyone reads the same way." : steps[current].hint}</p>
    </section>
  );
}
