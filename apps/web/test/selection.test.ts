import { expect, test } from "bun:test";
import { panForSelection } from "../map/selection.ts";

const map = { left: 0, top: 0, right: 640, bottom: 400 };
const card = { left: 249, top: 304, right: 607, bottom: 388 };
const pin = (left: number, top: number) => ({ left, top, right: left + 44, bottom: top + 44 });

test("opening a card preserves a visible pin above or beside it", () => {
  expect(panForSelection(pin(288, 141), card, map)).toEqual([0, 0]);
  expect(panForSelection(pin(199, 330), card, map)).toEqual([0, 0]);
});

test("a pin behind the card moves just clear of it, including at phone width", () => {
  expect(panForSelection(pin(570, 330), card, map)).toEqual([0, 80]);
  expect(panForSelection(pin(50, 308), { ...card, left: 10, right: 310, top: 314 }, { ...map, right: 320 })).toEqual([0, 48]);
});

test("a clipped pin moves inside the viewport before checking for card overlap", () => {
  expect(panForSelection(pin(-8, 360), card, map)).toEqual([-18, 14]);
  expect(panForSelection(pin(610, 330), card, map)).toEqual([24, 80]);
});
