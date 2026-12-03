import type { Session } from "@/middleware/index.ts";
import { getDeckCardIds, isDeckAssignedToUser } from "@/db/decks.ts";
import { logAnswer } from "@/db/answers.ts";
import {
  pendingGenerate,
  pendingParse,
  type PracticePendingState,
} from "./pending.ts";
import {
  deleteRecord,
  insertRecord,
  retrieveRecord,
  updateRecord,
  type PracticeRecordRaw,
} from "./record.ts";

type PracticeStatus =
  | { status: "new" }
  | {
      status: "active";
      remainingCardIds: number[];
      answerIds: number[];
      pending: PracticePendingState;
    }
  | { status: "finished"; answerIds: number[] };

const classifyPracticeRecord = (
  record: PracticeRecordRaw | undefined,
  givenAnswerId: number = -1,
): PracticeStatus => {
  if (!record) return { status: "new" };
  const remainingCardIds = JSON.parse(record.remaining_card_ids);
  const answerIds = JSON.parse(record.answer_ids);
  if (!record.pending) return { status: "finished", answerIds };
  return {
    status: "active",
    remainingCardIds,
    answerIds,
    pending: pendingParse(record.pending, givenAnswerId),
  };
};

type PracticeState = {
  remainingCardIds: number[];
  pending: PracticePendingState;
  answerIds: number[];
};

export class AnswerNotInOptionsError extends Error {}
export class DeckNotAssignedError extends Error {}

export const getPracticeState = (session: Session, deckId: number) => {
  if (!isDeckAssignedToUser(deckId, session.userId))
    throw new DeckNotAssignedError("Deck not assigned to user");

  const status = classifyPracticeRecord(retrieveRecord(session, deckId));
  switch (status.status) {
    case "new":
      return getPracticeStateNew(session, deckId); // NoRecord × GET
    case "active":
      return status; // Active × GET
    case "finished":
      return status; // Finished × GET
  }
};

export const submitPracticeAnswer = (
  session: Session,
  deckId: number,
  givenAnswerId: number,
  token: string,
) => {
  if (!isDeckAssignedToUser(deckId, session.userId))
    throw new DeckNotAssignedError("Deck not assigned to user");

  const status = classifyPracticeRecord(
    retrieveRecord(session, deckId),
    givenAnswerId,
  );
  switch (status.status) {
    case "new":
    case "finished":
      return { redirect: true }; // nothing valid to grade, bounce to GET
    case "active":
      if (token !== status.pending.token)
        // token mismatch, bounce to GET
        return { redirect: true };

      // Active × POST
      return gradeAndAdvance(session, deckId, status, givenAnswerId);
  }
};

export const restartPractice = (session: Session, deckId: number) => {
  if (!isDeckAssignedToUser(deckId, session.userId))
    throw new DeckNotAssignedError("Deck not assigned to user");

  deleteRecord(session, deckId);
};

const gradeAndAdvance = (
  session: Session,
  deckId: number,
  status: Extract<PracticeStatus, { status: "active" }>,
  givenAnswerId: number,
) => {
  if (!status.pending.options.map((o) => o.id).includes(givenAnswerId))
    throw new AnswerNotInOptionsError("Given answer not present in options.");

  const answerId = logAnswer(
    session.userId,
    status.pending.answer.id,
    JSON.stringify(status.pending.options.map((o) => o.id)),
    givenAnswerId,
    "practice",
  );
  const answerIds = [...status.answerIds, answerId];

  if (status.remainingCardIds.length) {
    const remainingCardIds = [...status.remainingCardIds];
    const nextPending = pendingGenerate(remainingCardIds.pop() as number);
    updateRecord(session, deckId, nextPending, remainingCardIds, answerIds);
    return { ...status, pending: status.pending, remainingCardIds, answerIds };
  }

  updateRecord(session, deckId, null, status.remainingCardIds, answerIds);
  // keep the graded card, so the last answer shows its marks too
  return { status: "finished" as const, answerIds, graded: status.pending };
};

const getPracticeStateNew = (
  session: Session,
  deckId: number,
): PracticeState => {
  const remainingCardIds: PracticeState["remainingCardIds"] = getDeckCardIds(
    deckId,
  ).sort(() => Math.random() - 0.5);
  const pending = pendingGenerate(remainingCardIds.pop() as number);
  const answerIds: number[] = [];

  insertRecord(session, deckId, remainingCardIds, answerIds, pending);

  return {
    remainingCardIds,
    pending,
    answerIds,
  };
};
