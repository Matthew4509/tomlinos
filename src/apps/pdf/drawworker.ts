// The PDF Viewer's worker: opens the file and draws its pages (drawjob.ts), and says first whether it can draw here. A
// job that takes too long is ended by stopping this worker (drawguard.ts), never by waiting.
import { DrawSide, canDraw, type DrawAnswer, type DrawJob } from './drawjob.ts';

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<DrawJob>) => void) | null;
  postMessage(m: DrawAnswer, transfer: Transferable[]): void;
};
const side = new DrawSide(() => new OffscreenCanvas(1, 1), (answer, transfer = []) => scope.postMessage(answer, transfer));
scope.onmessage = e => void side.handle(e.data);
scope.postMessage({ kind: 'ready', canvas: canDraw() }, []);
