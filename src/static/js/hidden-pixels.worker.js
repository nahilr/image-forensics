import { readHiddenJpeg, readHiddenPng, readHiddenWebp } from './hidden-pixels.js';

self.onmessage = async ({ data }) => {
  try {
    const sig = new Uint8Array(await data.file.slice(0, 12).arrayBuffer());
    let result;
    if (sig[0] === 0xff && sig[1] === 0xd8) {
      result = await readHiddenJpeg(data.file);
    } else if (sig[0] === 0x52 && sig[1] === 0x49 && sig[2] === 0x46 && sig[3] === 0x46 &&
               sig[8] === 0x57 && sig[9] === 0x45 && sig[10] === 0x42 && sig[11] === 0x50) {
      result = await readHiddenWebp(data.file);
    } else {
      result = await readHiddenPng(data.file);
    }
    self.postMessage({ result }, [result.data.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message || 'Hidden pixel inspection failed.' });
  }
};
