import test from "node:test";
import assert from "node:assert/strict";
import { extractPlane, readBmpSamples, hexDump } from "../src/static/js/steg-planes.js";

test("plane packing handles traversal, significance, channel order and incomplete bytes", () => {
  const image = {width:4,height:2,alpha:true,data:Uint8Array.from([1,0,1,0,0,0,0,1].flatMap(v=>[v,0,0,128]))};
  const run = opts => extractPlane(image,{channels:"R", bit:0, order:"row", packing:"msb",...opts});
  assert.deepEqual([...run().bytes],[0xa1]);
  assert.deepEqual([...run({packing:"lsb"}).bytes],[0x85]);
  assert.deepEqual([...run({order:"column"}).bytes],[0x89]);
  assert.equal(run({channels:"RGB"}).bytes[0],0x82);
  assert.equal(run({channels:"BGR"}).bytes[0],0x20);
  assert.equal(run({channels:"A",bit:7}).bytes[0],255);
  image.width = 3;
  assert.equal(run().bytes.length,0);
  image.alpha = false;
  assert.throws(()=>run({channels:"A"}));
  assert.match(hexDump(Uint8Array.of(65,0),32),/^00000020  41 00 +A\.$/);
});

test("BMP uses stored BGR triplets, orientation and aligned rows", () => {
  const bytes = new Uint8Array(62), view = new DataView(bytes.buffer);
  bytes.set([66,77]); bytes[10]=54; bytes[14]=40; bytes[18]=1; bytes[22]=2; bytes[26]=1; bytes[28]=24;
  bytes.set([3,2,1,99,6,5,4,98],54);
  assert.deepEqual([...readBmpSamples(bytes).data],[4,5,6,255,1,2,3,255]);
  view.setInt32(22,-2,true);
  assert.equal(readBmpSamples(bytes).data[0],1);
  assert.throws(()=>readBmpSamples(bytes.slice(0,-1)));
});
