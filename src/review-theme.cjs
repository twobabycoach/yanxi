// SPDX-License-Identifier: MPL-2.0
const reviewPalettes = Object.freeze({
  obsidian: '跟随 Obsidian',
  pine: '松青',
  mist: '雾蓝',
  clay: '陶棕',
  dusk: '暮紫'
});

function normalizeReviewPalette(value) {
  return typeof value === 'string' && Object.hasOwn(reviewPalettes, value) ? value : 'obsidian';
}

const keycapPalettes = { classic: '经典彩键', neon: '霓虹街机', candy: '糖果手柄' };
const keycapPalette = value => Object.hasOwn(keycapPalettes, value) ? value : 'classic';

module.exports = { reviewPalettes, normalizeReviewPalette, keycapPalettes, keycapPalette };
