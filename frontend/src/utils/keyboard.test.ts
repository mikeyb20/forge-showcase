import { describe, expect, it } from 'vitest';
import { isSliderKey, isSliderTarget, isTypingTarget } from './keyboard.ts';

function input(type: string): HTMLInputElement {
  const el = document.createElement('input');
  el.type = type;
  return el;
}

describe('isTypingTarget', () => {
  it('is true for text fields, textareas, selects and contenteditable', () => {
    expect(isTypingTarget(input('text'))).toBe(true);
    expect(isTypingTarget(input('search'))).toBe(true);
    expect(isTypingTarget(input('password'))).toBe(true);
    expect(isTypingTarget(document.createElement('textarea'))).toBe(true);
    expect(isTypingTarget(document.createElement('select'))).toBe(true);
    const div = document.createElement('div');
    div.contentEditable = 'true';
    // jsdom doesn't compute isContentEditable from the attribute.
    Object.defineProperty(div, 'isContentEditable', { value: true });
    expect(isTypingTarget(div)).toBe(true);
  });

  it('is false for sliders, checkboxes, buttons and non-elements', () => {
    expect(isTypingTarget(input('range'))).toBe(false);
    expect(isTypingTarget(input('checkbox'))).toBe(false);
    expect(isTypingTarget(document.createElement('button'))).toBe(false);
    expect(isTypingTarget(window)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe('isSliderKey', () => {
  it('leaves arrows and paging keys to a focused slider only', () => {
    const range = input('range');
    const aria = document.createElement('div');
    aria.setAttribute('role', 'slider');
    expect(isSliderTarget(range)).toBe(true);
    expect(isSliderTarget(aria)).toBe(true);
    expect(isSliderKey({ key: 'ArrowLeft', target: range })).toBe(true);
    expect(isSliderKey({ key: 'Home', target: aria })).toBe(true);
    expect(isSliderKey({ key: ' ', target: range })).toBe(false);
    expect(isSliderKey({ key: 'v', target: range })).toBe(false);
    expect(isSliderKey({ key: 'ArrowLeft', target: document.body })).toBe(false);
  });
});
