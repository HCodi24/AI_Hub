// Binary fixtures for client-only tests. Split inside each length field too.
module.exports = function frames(rows) {
  return new Response(new ReadableStream({
    start(controller) {
      for(const row of rows){
        const bytes=row.cached || row.error || row.waiting!==undefined ? 0 : 24;
        const header=Buffer.from(JSON.stringify({bytes,...(bytes?{stepSize:12,volume:1000,bounds:[0,0,0,20,20,10]}:{}),...row}));
        const length=Buffer.alloc(4);
        length.writeUInt32LE(header.length);
        controller.enqueue(length.subarray(0,2));
        controller.enqueue(Buffer.concat([length.subarray(2),header,Buffer.alloc(bytes)]));
      }
      controller.close();
    }
  }));
};
