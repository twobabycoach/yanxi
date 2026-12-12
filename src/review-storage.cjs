// SPDX-License-Identifier: MPL-2.0
const { isMobile, randomUUID } = require('./runtime.cjs');

const conflict = () => Error('复习记录已在别处更改，请等待同步完成后重新加载研习。');

// Keep the disk snapshot that the engine actually validated. An unreadable
// version from a sync provider must never become the base of a later write.
class ReviewStorage {
  constructor(vault, pluginId) {
    this.adapter = vault.adapter;
    this.file = vault.configDir + '/plugins/' + pluginId + '/review-state.json';
  }
  async snapshot() {
    const { adapter, file } = this;
    if (await adapter.exists(file)) return adapter.read(file);
    if (await adapter.exists(file + '.bak'))
      throw Error('暂时找不到复习记录，已保留备份。请等笔记库同步完成再重新加载研习。');
    return null;
  }
  async read() {
    this.saved = await this.snapshot();
    return this.saved;
  }
  async write(text) {
    const { adapter, file, saved } = this;
    if (await this.snapshot() !== saved) throw conflict();
    if (saved != null) {
      await adapter.write(file + '.bak', saved);
      if (isMobile && await adapter.read(file + '.bak') !== saved) throw Error('复习备份核对失败，未改动复习记录。');
    }
    // A mobile adapter may refuse rename over an existing file. Its process
    // callback compares the *latest* contents inside the read/write operation.
    if (isMobile && saved != null) {
      let started = false;
      try {
        if (typeof adapter.process === 'function') {
          await adapter.process(file, current => {
            if (current !== saved) throw conflict();
            started = true;
            return text;
          });
        } else {
          if (await this.snapshot() !== saved) throw conflict();
          started = true;
          await adapter.write(file, text);
        }
      } catch (error) {
        if (started) {
          const after = await adapter.read(file).catch(() => null);
          if (after === text) { this.saved = text; return; }
          if (after !== saved) error.uncertain = true;
        }
        throw error;
      }
    } else {
      const temp = file + '.' + randomUUID() + '.tmp';
      try {
        await adapter.write(temp, text);
        // Sync may have delivered a replacement while the temp file was written.
        if (await this.snapshot() !== saved) throw conflict();
        if (!isMobile && typeof adapter.getFullPath === 'function') {
          await require('fs/promises').rename(adapter.getFullPath(temp), adapter.getFullPath(file));
        } else await adapter.rename(temp, file);
      } catch (error) {
        if (adapter.remove) await adapter.remove(temp).catch(() => {});
        throw error;
      }
    }
    try {
      if (await adapter.read(file) !== text) throw Error('复习记录保存后核对失败，请重新加载研习并检查备份。');
      this.saved = text;
    } catch (error) { error.uncertain = true; throw error; }
  }
}
module.exports = { ReviewStorage };
