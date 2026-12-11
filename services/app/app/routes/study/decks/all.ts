import { Hono } from "hono";
import { type AppEnv } from "@/app/types.ts";
import { layout, quizView } from "@/views/index.ts";
import { html } from "hono/html";
import { assertSession } from "@/middleware/session.ts";
import { createQuizState, getQuizState } from "@/db/quiz.ts";
import { getStudyCounts } from "@/db/cards.ts";

const app = new Hono<AppEnv>();

const heading = (userId: number) => {
  const counts = getStudyCounts(userId);
  return html`<h2>Study all (${counts.due} due, ${counts.new} new)</h2>`;
};

app.get("/", (c) => {
  const session = c.get("session");
  assertSession(session);

  const quizState = createQuizState(session);

  return c.html(
    layout({
      children: html`
        ${heading(session.userId)}
        <a href="${c.req.path.replace(/\/[^/]+$/, "")}">Back to decks</a>
        ${"error" in quizState
          ? html`<p>${quizState.error}</p>`
          : quizView({
              c,
              isForm: true,
              quizState,
            })}
      `,
      navigation: c.get("nav"),
      session: c.get("session"),
      title: `Study area: Due cards${"answer" in quizState ? ` (${quizState.answer.front})` : ""}`,
    }),
  );
});

app.post("/", async (c) => {
  const session = c.get("session");
  const body = await c.req.parseBody();
  const question_token = body.token as string;
  const answer = Number(body.answer);

  assertSession(session);

  const quizState = getQuizState(session, question_token, answer);

  return c.html(
    layout({
      children: html`
        ${heading(session.userId)}
        <a href="${c.req.path.replace(/\/[^/]+$/, "")}">Back to decks</a>
        ${"error" in quizState
          ? html`<p>${quizState.error}</p>`
          : quizView({
              c,
              isForm: false,
              quizState,
            })}
      `,
      navigation: c.get("nav"),
      session: c.get("session"),
      title: "Study area",
    }),
  );
});

export default app;
