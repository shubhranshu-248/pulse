/** Live analysis worker: reads the capture ring buffer and runs the LiveAnalyser (8.1, 8.5). */
import { runLiveWorker, type WorkerScopeLike } from '@pulse/engine';

runLiveWorker(self as unknown as WorkerScopeLike);
