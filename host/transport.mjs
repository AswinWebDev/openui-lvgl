// Adapt any byte stream (a serial port, a TCP socket, a child process) to the
// gateway's line transport. The device side frames lines the same way.
//
//   import { SerialPort } from "serialport";            // not a dependency
//   const port = new SerialPort({ path: "/dev/ttyACM0", baudRate: 921600 });
//   const gw = createGateway({ transport: lineTransport(port) });

/**
 * @param {{ write(data: string): unknown, on(event: "data", cb: (chunk: Buffer|string) => void): unknown, end?(): unknown }} stream
 */
export function lineTransport(stream) {
  let onLine = () => {};
  let buf = "";
  const decoder = new TextDecoder();
  stream.on("data", (chunk) => {
    buf += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, "");
      buf = buf.slice(nl + 1);
      onLine(line);
    }
  });
  return {
    send: (text) => stream.write(text),
    onLine(cb) {
      onLine = cb;
    },
    close: () => stream.end?.(),
  };
}
