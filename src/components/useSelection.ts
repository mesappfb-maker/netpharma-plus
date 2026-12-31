"use client";

import { useSyncExternalStore } from "react";
import {
  EMPTY_SELECTION,
  readSelection,
  subscribeSelection,
} from "@/lib/selection";
import type { SelectionLine } from "@/lib/selection";

export function useSelection(): readonly SelectionLine[] {
  return useSyncExternalStore<readonly SelectionLine[]>(
    subscribeSelection,
    readSelection,
    () => EMPTY_SELECTION
  );
}
