import { db } from "@/db/index.ts";
import { MIN_CARDS_FOR_ASSIGNMENT } from "@/db/decks.ts";

export type Card = {
  back: string;
  front: string;
  id: number;
  isAnswer?: boolean;
  isCorrect?: boolean;
  isWrong?: boolean;
};

export type CardMetrics = {
  card_id: number;
  front: string;
  deck_id: number;
  deck_name: string;
  answered: number;
  correct: number;
  wrong: number;
  correct_pct: number;
  wrong_pct: number;
};

export const getCards = (...cardIds: number[]) =>
  !cardIds.length
    ? []
    : db
        .prepare(
          `SELECT id, front, back FROM cards WHERE id IN (${cardIds.map(() => "?").join(", ")})`,
        )
        .all<Card>(...cardIds);

// New cards are mixed in with due reviews, one in every NEW_CARD_EVERY
// answers, up to NEW_CARDS_PER_DAY a day, so a backlog of reviews never
// keeps a student from new words. Days start at midnight UTC.
const NEW_CARDS_PER_DAY = 30;
const NEW_CARD_EVERY = 4;

const getDueCard = (userId: number) =>
  db
    .prepare(
      `
SELECT
    c.id,
    c.front,
    c.back
FROM
    cards c
    JOIN deck_assignments AS da ON da.deck_id = c.deck_id AND da.student_id = ?
    JOIN review_state AS rs ON rs.card_id = c.id AND rs.user_id = da.student_id
WHERE
    rs.due_at <= datetime('now')
ORDER BY
    rs.due_at ASC
LIMIT
    1`,
    )
    .get<Card>(userId);

const getNewCard = (userId: number) =>
  db
    .prepare(
      `
SELECT
    c.id,
    c.front,
    c.back
FROM
    cards c
    JOIN deck_assignments AS da ON da.deck_id = c.deck_id AND da.student_id = ?
    LEFT JOIN review_state AS rs
        ON rs.card_id = c.id AND rs.user_id = da.student_id
WHERE
    rs.id IS NULL
ORDER BY
    c.id
LIMIT
    1`,
    )
    .get<Card>(userId);

// Study answers given today, and how many cards were answered for the first
// time today. Both come from the answers log, so no extra state is kept.
const getTodayCounts = (userId: number) =>
  db
    .prepare(
      `
SELECT
    (
        SELECT COUNT(*)
        FROM answers
        WHERE user_id = ?
            AND answer_type = 'study'
            AND created_at >= datetime('now', 'start of day')
    ) AS answers,
    (
        SELECT COUNT(*)
        FROM (
            SELECT MIN(created_at) AS first_at
            FROM answers
            WHERE user_id = ? AND answer_type = 'study'
            GROUP BY card_id
        )
        WHERE first_at >= datetime('now', 'start of day')
    ) AS introduced`,
    )
    .get<{ answers: number; introduced: number }>(userId, userId) ?? {
    answers: 0,
    introduced: 0,
  };

export const getNextCard = (userId: number) => {
  const today = getTodayCounts(userId);
  const newCard = () =>
    today.introduced < NEW_CARDS_PER_DAY ? getNewCard(userId) : undefined;
  const newTurn = today.introduced * NEW_CARD_EVERY <= today.answers;
  return (newTurn && newCard()) || getDueCard(userId) || newCard();
};

export const getNextCardPractice = (deck_id: number, answerIds: number[]) =>
  db
    .prepare(
      `
SELECT
    c.id,
    c.front,
    c.back
FROM
    cards c
WHERE
    c.deck_id = ?
    ${
      answerIds.length
        ? `AND c.id NOT IN (
      SELECT
        card_id
      FROM
        answers
      WHERE
        id IN (${answerIds.map(() => "?").join(", ")})
      )`
        : ""
    }
`,
    )
    .get<Card>(deck_id, ...answerIds);

export const getNextCardDue = (userId: number) =>
  db
    .prepare(
      `
SELECT
    rs.due_at
FROM
    review_state AS rs
    JOIN cards AS c ON c.id = rs.card_id
    JOIN deck_assignments AS da ON da.deck_id = c.deck_id AND da.student_id = rs.user_id
WHERE
    rs.user_id = ?
ORDER BY
    rs.due_at
LIMIT
    1`,
    )
    .get<{ due_at: string }>(userId)?.due_at;

// Splits a back on slashes outside brackets, so "zijn/haar" gives two parts
// and "(ik/hij) ging" one. A bracketed hint stays part of its word.
export const backParts = (back: string) => {
  const parts = [""];
  let depth = 0;
  for (const char of back.toLowerCase()) {
    if (char === "(") depth++;
    if (char === ")") depth = Math.max(0, depth - 1);
    if (char === "/" && depth === 0) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
};

const stripHints = (part: string) =>
  part.replace(/\([^()]*\)/g, "").replace(/\s+/g, " ").trim();

// Two parts clash when they're equal, or equal without hints while one of
// them has no hint: "dat" clashes with "dat (daar)", but "de (m)" doesn't
// with "de (v)", because there the hints tell them apart.
const partsClash = (a: string, b: string) => {
  if (a === b) return true;
  const strippedA = stripHints(a);
  const strippedB = stripHints(b);
  return strippedA === strippedB && (a === strippedA || b === strippedB);
};

// Wrong options come from the answer's own deck. A card whose back clashes
// with the answer's back could also be right, so it's left out.
export const getExtraCards = (cardId: number) => {
  const deckCards = db
    .prepare(
      `
SELECT
  c.id,
  c.front,
  c.back
FROM
  cards AS c
  JOIN cards AS answer ON answer.id = ? AND answer.deck_id = c.deck_id
WHERE
  c.id != answer.id`,
    )
    .all<Card>(cardId);
  const answer = getCards(cardId)[0];
  if (!answer) return [];

  const answerParts = backParts(answer.back);
  const seenBacks = new Set<string>();
  const candidates = deckCards.filter((card) => {
    const back = card.back.toLowerCase();
    if (seenBacks.has(back)) return false;
    seenBacks.add(back);
    return !backParts(card.back).some((part) =>
      answerParts.some((answerPart) => partsClash(part, answerPart)),
    );
  });

  return candidates
    .sort(() => Math.random() - 0.5)
    .slice(0, MIN_CARDS_FOR_ASSIGNMENT - 1);
};

export const getDeckCards = (deckId: number) =>
  db
    .prepare("SELECT id, front, back FROM cards WHERE deck_id = ?")
    .all<Card>(deckId);

const getCardMetricsQuery = (cardWhere = false) => `
SELECT
    c.id AS card_id,
    c.front,
    c.deck_id,
    d.name AS deck_name,
    COUNT(a.card_id) AS answered,
    SUM(CASE WHEN a.card_id = a.answer_id THEN 1 ELSE 0 END) AS correct,
    SUM(CASE WHEN a.card_id != a.answer_id THEN 1 ELSE 0 END) AS wrong,
    ROUND(100.0 * SUM(CASE WHEN a.card_id = a.answer_id THEN 1 ELSE 0 END) / NULLIF(COUNT(a.card_id), 0), 0) AS correct_pct,
    ROUND(100.0 * SUM(CASE WHEN a.card_id != a.answer_id THEN 1 ELSE 0 END) / NULLIF(COUNT(a.card_id), 0), 0) AS wrong_pct
FROM
    cards AS c
    JOIN deck_assignments AS da ON da.deck_id = c.deck_id AND da.student_id = ?
    LEFT JOIN decks AS d ON d.id = c.deck_id
    LEFT JOIN answers AS a ON a.card_id = c.id AND a.user_id = da.student_id -- same as first JOIN, therefore reusable here
${
  cardWhere
    ? `WHERE
    c.id = ?
`
    : ""
}GROUP BY
    c.id
ORDER BY
    c.deck_id, c.id
`;

export const getCardMetricsForUser = (userId: number) =>
  db.prepare(getCardMetricsQuery()).all<CardMetrics>(userId);

export const getCardMetricsForUserCard = (userId: number, cardId: number) =>
  db.prepare(getCardMetricsQuery(true)).get<CardMetrics>(userId, cardId);

// Due: seen cards whose review time has come. New: cards never answered
// (no review_state row, so due_at is NULL). Kept apart so assigning a deck
// doesn't show its whole size as due.
export const getStudyCounts = (userId: number) =>
  db
    .prepare(
      `
SELECT
    COALESCE(SUM(rs.due_at <= datetime('now')), 0) AS due,
    COALESCE(SUM(rs.due_at IS NULL), 0) AS new
FROM
    cards AS c
    JOIN deck_assignments AS da ON da.deck_id = c.deck_id AND da.student_id = ?
    LEFT JOIN review_state AS rs ON rs.card_id = c.id AND rs.user_id = da.student_id
`,
    )
    .get<{ due: number; new: number }>(userId) ?? { due: 0, new: 0 };

export const getDueForecast = (userId: number) =>
  db
    .prepare(
      `
  SELECT
    COALESCE(SUM(rs.due_at <= datetime('now', '+1 day')), 0) AS next_24h,
    COALESCE(SUM(rs.due_at >  datetime('now', '+1 day') AND rs.due_at <= datetime('now', '+7 days')), 0) AS this_week,
    COALESCE(SUM(rs.due_at >  datetime('now', '+7 days')), 0) AS later
  FROM review_state AS rs
    JOIN cards AS c ON c.id = rs.card_id
    JOIN deck_assignments AS da ON da.deck_id = c.deck_id AND da.student_id = rs.user_id
  WHERE rs.user_id = ? AND rs.due_at > datetime('now')
  `,
    )
    .get<{ next_24h: number; this_week: number; later: number }>(userId) ?? {
    next_24h: 0,
    this_week: 0,
    later: 0,
  };
