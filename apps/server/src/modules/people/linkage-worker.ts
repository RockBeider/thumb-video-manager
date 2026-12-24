import { parentPort, workerData } from 'node:worker_threads';
import { averageLinkage, type LinkageInput } from './linkage.ts';

parentPort!.postMessage(averageLinkage(workerData as LinkageInput));
