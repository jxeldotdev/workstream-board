// Runs the sync for a board in remote mode. It is loaded in no other mode.
import { join } from "node:path";
import { openBucket } from "../bucket.ts";
import { openSync, type Sync } from "./engine.ts";
import { openPictures, type Pictures, type PictureSource } from "./pictures.ts";
import { openSecretCheck } from "./secrets.ts";
import type { SyncStatus } from "./types.ts";

const AGAIN = 30_000; // milliseconds until the next try, when the sync cannot even begin

// `state` is the state folder of the board.
export type Place = { plans: string; state: string; bucket: string };

export const syncFolder = (state: string) => join(state, "sync");

// Rejects when the address, the keys or a package are wrong. It asks the network for nothing.
export async function checkPlace(bucket: string): Promise<void> {
  await openBucket(bucket, "the plans");
  await openSecretCheck();
}

// Rejects like `checkPlace`.
export async function openSyncFor({ plans, state, bucket }: Place, onStatus?: (status: SyncStatus) => void): Promise<Sync> {
  const [there, secretIn] = [await openBucket(bucket, "the plans"), await openSecretCheck()];
  return openSync({ plans, state: syncFolder(state), bucket: there, secretIn, onStatus });
}

const PATIENCE = 60_000; // milliseconds for one picture, also on a slow line

// The pictures of a sync that runs in this process. isReader: also bring the lists of other computers while another process does the sync.
export async function openPicturesFor({ state, bucket }: Omit<Place, "plans">, sync: Sync, source: PictureSource, { isReader = false, ...more }: { isReader?: boolean; onNews?: () => void; onError?: (error: string) => void } = {}): Promise<Pictures> {
  let isBegun = false; // the documents go first
  const isGood = () => {
    const { state: now } = sync.status();
    isBegun ||= now === "synced";
    return isBegun && (now === "synced" || now === "syncing");
  };
  const maySend = () => isGood() && sync.isMine();
  return openPictures({ state: syncFolder(state), bucket: await openBucket(bucket, "the pictures", PATIENCE), source, maySend, mayLook: isReader ? isGood : maySend, ...more });
}

// For a service: what is wrong shows in the status, and it tries again until somebody puts it right.
export class BoardSync {
  #place: Place;
  #onStatus: () => void;
  #source: PictureSource | null;
  #sync: Sync | null = null;
  #pictures: Pictures | null = null;
  #isStopped = false;
  #before: SyncStatus = { state: "starting", lastSync: null, held: [], conflicts: [], lastError: null };
  #told: string | null = null;

  // Without a source, pictures are left out.
  constructor(place: Place, onStatus: () => void, source: PictureSource | null = null) {
    this.#place = place;
    this.#source = source;
    this.#onStatus = onStatus;
  }

  status(): SyncStatus {
    return this.#sync?.status() ?? this.#before;
  }

  get pictures(): Pictures | null {
    return this.#pictures;
  }

  async start(): Promise<void> {
    try {
      const sync = await openSyncFor(this.#place, (status) => this.#tell(status));
      if (this.#isStopped) return void (await sync.stop());
      this.#sync = sync;
      sync.start();
      if (this.#source) await this.#startPictures(sync, this.#source);
    } catch (error) {
      if (this.#isStopped) return;
      this.#before = { ...this.#before, state: "failing", lastError: error instanceof Error ? error.message : String(error) };
      this.#tell(this.#before);
      setTimeout(() => void this.start(), AGAIN).unref();
    }
  }

  // The documents are synced also when this fails.
  async #startPictures(sync: Sync, source: PictureSource): Promise<void> {
    const onError = (error: string) => console.error(`Workstream board: the pictures are not synced: ${error}`);
    try {
      const pictures = await openPicturesFor(this.#place, sync, source, { isReader: true, onNews: this.#onStatus, onError });
      if (this.#isStopped) return void (await pictures.stop());
      this.#pictures = pictures;
      pictures.start();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  // The log has each new error once.
  #tell({ lastError }: SyncStatus): void {
    if (lastError !== this.#told && lastError) console.error(`Workstream board: the plans are not synced: ${lastError}`);
    this.#told = lastError;
    this.#onStatus();
  }

  async stop(): Promise<void> {
    this.#isStopped = true;
    await this.#pictures?.stop();
    await this.#sync?.stop();
  }
}
