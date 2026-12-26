// Feedback queue host calls: caller's own items (/api/feedback) and admin triage (/api/admin/feedback).
import { answerFailure, networkFailure, type CairnClient, type Schema } from "@cairn/client";

import { Missing, ReadFailed } from "./host.ts";

export type FeedbackItem = Schema<"FeedbackItem">;
export type FeedbackCounts = Schema<"FeedbackCounts">;
export type FeedbackList = Schema<"FeedbackList">;
export type FeedbackCategory = Schema<"FeedbackCategory">;
export type FeedbackStatusFilter = Schema<"FeedbackStatusFilter">;
export type FeedbackMode = Schema<"FeedbackMode">;
export type FeedbackElement = Schema<"FeedbackElement">;
export type CreateFeedbackRequest = Schema<"CreateFeedbackRequest">;
export type UpdateFeedbackRequest = Schema<"UpdateFeedbackRequest">;

export interface FeedbackHost {
  list(status?: FeedbackStatusFilter, limit?: number): Promise<FeedbackList>;
  create(request: CreateFeedbackRequest): Promise<FeedbackItem>;
  update(id: number, request: UpdateFeedbackRequest): Promise<FeedbackItem>;
  remove(id: number): Promise<void>;
  adminList(status?: FeedbackStatusFilter, limit?: number): Promise<FeedbackList>;
  adminUpdate(id: number, request: UpdateFeedbackRequest): Promise<FeedbackItem>;
  adminRemove(id: number): Promise<void>;
}

interface Reply<T> {
  data?: T;
  error?: unknown;
  response: Response;
}

async function answered<T>(what: string, call: () => Promise<Reply<T>>): Promise<T> {
  let reply: Reply<T>;
  try {
    reply = await call();
  } catch (thrown) {
    throw new ReadFailed(networkFailure(thrown));
  }
  if (reply.data !== undefined) {
    return reply.data;
  }
  if (reply.response.status === 404) {
    throw new Missing(what);
  }
  throw new ReadFailed(answerFailure(reply.response.status, reply.error));
}

function listQuery(status?: FeedbackStatusFilter, limit?: number) {
  return {
    ...(status === undefined ? {} : { status }),
    ...(limit === undefined ? {} : { limit }),
  };
}

export function serverFeedback(client: CairnClient): FeedbackHost {
  return {
    list: (status, limit) =>
      answered("feedback", () => client.GET("/api/feedback", { params: { query: listQuery(status, limit) } })),
    create: async (request) =>
      (await answered("feedback", () => client.POST("/api/feedback", { body: request }))).item,
    update: async (id, request) =>
      (
        await answered(`feedback #${String(id)}`, () =>
          client.PATCH("/api/feedback/{id}", { params: { path: { id } }, body: request }),
        )
      ).item,
    remove: async (id) => {
      await answered(`feedback #${String(id)}`, () =>
        client.DELETE("/api/feedback/{id}", { params: { path: { id } } }),
      );
    },
    adminList: (status, limit) =>
      answered("admin feedback", () =>
        client.GET("/api/admin/feedback", { params: { query: listQuery(status, limit) } }),
      ),
    adminUpdate: async (id, request) =>
      (
        await answered(`feedback #${String(id)}`, () =>
          client.PATCH("/api/admin/feedback/{id}", { params: { path: { id } }, body: request }),
        )
      ).item,
    adminRemove: async (id) => {
      await answered(`feedback #${String(id)}`, () =>
        client.DELETE("/api/admin/feedback/{id}", { params: { path: { id } } }),
      );
    },
  };
}
