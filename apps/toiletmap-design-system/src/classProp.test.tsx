import { type ComponentChild, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import Badge from "./components/Badge/Badge";
import Icon from "./components/Icon/Icon";
import InputField from "./components/InputField/InputField";
import Logo from "./components/Logo/Logo";
import Notice from "./components/Notice/Notice";
import Tag from "./components/Tag/Tag";
import TextArea from "./components/TextArea/TextArea";
import VisuallyHidden from "./utilities/VisuallyHidden/VisuallyHidden";

let container: HTMLElement | undefined;

afterEach(() => {
  if (container) act(() => render(null, container as HTMLElement));
  container?.remove();
});

const outerClass = (node: ComponentChild) => {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => render(node, container as HTMLElement));
  return container.firstElementChild?.className;
};

// Button and IconButton are covered in Button.test.tsx.
describe("extra classes: every component takes `class` and puts it after its own", () => {
  it.each<[string, ComponentChild, string]>([
    ["Badge", <Badge class="extra">New</Badge>, "badge badge--neutral extra"],
    ["Tag", <Tag class="extra">Tag</Tag>, "tag extra"],
    ["InputField", <InputField class="extra" />, "input extra"],
    ["TextArea", <TextArea class="extra" />, "text-area extra"],
    ["Icon", <Icon icon="check" class="extra" />, "icon extra"],
    ["Logo", <Logo src="/logo.svg" class="extra" />, "logo extra"],
    [
      "VisuallyHidden",
      <VisuallyHidden class="extra">Hidden</VisuallyHidden>,
      "visually-hidden extra",
    ],
    ["Notice", <Notice class="extra">Body</Notice>, "notice notice--info extra"],
  ])("%s", (_name, node, expected) => {
    expect(outerClass(node)).toBe(expected);
  });
});
