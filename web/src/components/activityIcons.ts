import {
  ArrowDownLeft,
  ArrowUpRight,
  Bot,
  Coins,
  Receipt,
  ShieldCheck,
  TrendingUp,
  UserPlus,
} from "lucide-react";
import type { SessionTxCategory } from "../context/MeridianContext";

export const ACTIVITY_ICONS: Record<SessionTxCategory, typeof Coins> = {
  account: UserPlus,
  faucet: ArrowDownLeft,
  invoice: Receipt,
  yield: TrendingUp,
  swap: ArrowUpRight,
  agent: Bot,
  x402: Coins,
  recovery: ShieldCheck,
};
