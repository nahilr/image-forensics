import { readHiddenJpeg, readHiddenPng } from './hidden-pixels.js';

self.onmessage = async ({ data }) => {
  try {
    const signature = new Uint8Array(await data.file.slice(0, 2).arrayBuffer());
    const result = signature[0] === 0xff && signature[1] === 0xd8 ? await readHiddenJpeg(data.file) : await readHiddenPng(data.file);
    self.postMessage({ result }, [result.data.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message || 'Hidden pixel inspection failed.' });
  }
};
