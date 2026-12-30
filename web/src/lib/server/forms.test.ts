// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { problemMessage, fieldErrors } from "#lib/problem.ts";
import { safeNext } from "./forms.ts";

describe("form helpers", { tags: ["unit"] }, () => {
  it("returns only to same-site paths after sign-in", () => {
    expect(safeNext("/books/1?x=2")).toBe("/books/1?x=2");
    for (const bad of [
      null,
      "",
      "https://evil.example/",
      "//evil.example/",
      "/\\evil.example",
      "/\t/evil.example",
      "/\n\\evil.example",
      "/.//evil.example",
      "books",
    ]) {
      expect(safeNext(bad)).toBe("/");
    }
  });

  it("shows every refusal as a plain message (WEB-8)", () => {
    const limited = (retryAfterSeconds?: number) =>
      problemMessage({
        status: 429,
        code: "rate.limited",
        title: "Too many requests",
        ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
      });
    expect(limited(840)).toBe("Too many attempts. Try again in 14 minutes.");
    expect(limited(61)).toBe("Too many attempts. Try again in 2 minutes.");
    expect(limited(60)).toBe("Too many attempts. Try again in 1 minute.");
    expect(limited(30)).toBe("Too many attempts. Try again in 30 seconds.");
    expect(limited()).toBe("Too many attempts. Wait a few minutes, then try again.");
    expect(
      problemMessage({ status: 401, code: "auth.sign-in-failed", title: "Sign-in failed", detail: "Not right." }),
    ).toBe("Not right.");
    expect(problemMessage({ status: 418, code: "x.unknown", title: "Short and stout" })).toBe("Short and stout");
    expect(
      fieldErrors({
        status: 400,
        code: "validation.invalid",
        title: "Invalid",
        fields: [
          { path: "password", code: "too-common" },
          { path: "username", code: "invalid" },
        ],
      }),
    ).toEqual({
      password: "That password is too common. Choose a less guessable one.",
      username: "2 to 40 letters, digits, dots, dashes or underscores.",
    });
  });
});
