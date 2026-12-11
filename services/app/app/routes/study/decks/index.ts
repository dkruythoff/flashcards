import { Hono } from "hono";
import { type AppEnv } from "@/app/types.ts";
import all from "./all.ts";
import { layout } from "@/views/index.ts";
import { html } from "hono/html";
import { getAssignedDecksWithMetrics } from "@/db/decks.ts";
import { assertSession, loadDeck } from "@/middleware/index.ts";
import { getDueForecast, getStudyCounts } from "@/db/cards.ts";
import { getNextCardDueMessage } from "@/db/quiz.ts";
import { default as deckStudy } from "@/app/routes/study/decks/:id/index.ts";

const app = new Hono<AppEnv>();

app.get("/", (c) => {
  const session = c.get("session");
  assertSession(session);
  const decks = getAssignedDecksWithMetrics(session.userId);
  const counts = getStudyCounts(session.userId);
  const forecast = getDueForecast(session.userId);

  return c.html(
    layout({
      children: html`<h2>My decks</h2>
        ${!decks.length
          ? html`<p>No decks assigned.</p>`
          : html`<p>
                ${counts.due + counts.new === 0
                  ? (getNextCardDueMessage(session.userId) ?? "All caught up!")
                  : html`<a class="button dark" href="${c.req.path}/all">
                      Study all - ${counts.due} due, ${counts.new} new
                      (Leitner method)
                    </a>`}
              </p>
              ${forecast.next_24h + forecast.this_week + forecast.later > 0
                ? html`<p>
                    Cards coming up: ${forecast.next_24h} in the next 24 hours ·
                    ${forecast.this_week} in the next week · ${forecast.later}
                    after that
                  </p>`
                : ""}
              <ul class="deck-list">
                ${decks.map(
                  (d) =>
                    html`<li class="deck">
                      <h3>${d.name}</h3>
                      <span class="count-wrapper">
                        Cards<br />
                        <span class="count">
                          <i class="icon" aria-hidden="true"></i>
                          ${d.card_count}
                        </span>
                      </span>
                      <span>
                        Answered<br />
                        ${d.answered === 0
                          ? html`<span>Not started yet.</span>`
                          : html`<span
                              class="meter"
                              style="--pct-g:${d.correct_pct}%;--pct-w:${d.wrong_pct}%"
                              data-g="${d.correct_pct}"
                              data-w="${d.wrong_pct}"
                            >
                              <span class="g">${d.correct}</span>
                              <span class="w">${d.wrong}</span>
                            </span>`}
                      </span>
                      <span class="practice-wrapper">
                        <a
                          href="${c.req.path}/${d.deck_id}"
                          class="button dark practice-btn"
                          >Practice deck</a
                        >
                      </span>
                    </li>`,
                )}
              </ul>`}`,
      navigation: c.get("nav"),
      session: c.get("session"),
      title: "Study area: My decks",
    }),
  );
});

app.route("/all", all);

app.use("/:id/*", loadDeck("/study/decks"));
app.route("/:id", deckStudy);

export default app;
