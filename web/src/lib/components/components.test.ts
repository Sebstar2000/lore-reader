// SPDX-License-Identifier: AGPL-3.0-only
// Component tests for every interactive component (WEB-57).
import { createRawSnippet, flushSync, type Component } from "svelte";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "#lib/test-utils.ts";
import Alert from "./Alert.svelte";
import Button from "./Button.svelte";
import Markdown from "./Markdown.svelte";
import PasswordField from "./PasswordField.svelte";
import TextField from "./TextField.svelte";

const text = (s: string) => createRawSnippet(() => ({ render: () => `<span>${s}</span>` }));
let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanup) c();
  cleanup = [];
});
function mounted<P extends Record<string, unknown>>(component: Component<P>, props: P): HTMLElement {
  const r = render(component, props);
  cleanup.push(r.destroy);
  return r.container;
}

describe("TextField", { tags: ["unit"] }, () => {
  it("labels the input and links its hint and error", () => {
    const c = mounted(TextField, { name: "username", label: "Username", hint: "Two or more", error: "Fill this in." });
    const input = c.querySelector("input")!;
    expect(c.querySelector("label")!.htmlFor).toBe(input.id);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const described = input.getAttribute("aria-describedby")!.split(" ");
    expect(described.map((id) => document.getElementById(id)!.textContent)).toEqual(["Fill this in.", "Two or more"]);
  });

  it("is plain without a hint or error, and keeps what is typed", () => {
    const c = mounted(TextField, { name: "email", label: "Email", value: "a@b.c" });
    const input = c.querySelector("input")!;
    expect(input.hasAttribute("aria-describedby")).toBe(false);
    expect(input.hasAttribute("aria-invalid")).toBe(false);
    expect(input.value).toBe("a@b.c");
    input.value = "x@y.z";
    input.dispatchEvent(new Event("input"));
    expect(input.value).toBe("x@y.z");
  });
});

describe("PasswordField", { tags: ["unit"] }, () => {
  it("is a password input with a show toggle once interactive", () => {
    const c = mounted(PasswordField, {
      name: "password",
      label: "Password",
      autocomplete: "current-password" as const,
    });
    const input = c.querySelector<HTMLInputElement>("#field-password")!;
    expect(input.type).toBe("password");
    expect(input.autocomplete).toBe("current-password");
    expect(input.required).toBe(true);
    const toggle = c.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(toggle.getAttribute("aria-controls")).toBe("field-password");
    toggle.click();
    flushSync();
    expect(input.type).toBe("text");
    toggle.click();
    flushSync();
    expect(input.type).toBe("password");
  });
});

describe("Alert", { tags: ["unit"] }, () => {
  it("announces errors and shows information politely", () => {
    expect(mounted(Alert, { children: text("Refused") }).querySelector('[role="alert"]')!.textContent).toBe("Refused");
    expect(mounted(Alert, { tone: "info", children: text("Note") }).querySelector('[role="status"]')).not.toBeNull();
  });
});

describe("Button", { tags: ["unit"] }, () => {
  it("submits by default and passes attributes through", () => {
    const b = mounted(Button, { disabled: true, children: text("Go") }).querySelector("button")!;
    expect(b.type).toBe("submit");
    expect(b.disabled).toBe(true);
    expect(b.className).toContain("primary");
  });
});

describe("Markdown (WEB-6, WEB-I5)", { tags: ["unit"] }, () => {
  it("renders the subset as elements", () => {
    const c = mounted(Markdown, {
      source: "Hello *there* and **you**.\n\n- one\n- two\n\n1. first\n\n> quoted _words_",
    });
    expect(c.querySelector("p em")!.textContent).toBe("there");
    expect(c.querySelector("p strong")!.textContent).toBe("you");
    expect([...c.querySelectorAll("ul li")].map((li) => li.textContent)).toEqual(["one", "two"]);
    expect(c.querySelector("ol li")!.textContent).toBe("first");
    expect(c.querySelector("blockquote p em")!.textContent).toBe("words");
  });

  it("shows raw HTML and script as inert text", () => {
    const evil = `<img src=x onerror="alert(1)"><script>alert(2)</script> [link](javascript:alert(3))`;
    const c = mounted(Markdown, { source: evil });
    expect(c.querySelector("img, script, a")).toBeNull();
    expect(c.textContent).toContain("<img src=x onerror=");
    expect(c.textContent).toContain("<script>alert(2)</script>");
  });
});
