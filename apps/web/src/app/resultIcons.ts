/**
 * One icon per Ergebnisgruppe (V2.4 «Icons statt viel Text»): the result buttons, the history and the previews show the
 * same symbol, so Markus recognises a result without reading. Unknown (admin-defined) groups get a neutral dot.
 */
import type { ResultGroupKey } from '@sales-portal/shared';
import {
  Ban,
  Building2,
  CalendarCheck,
  CalendarRange,
  CircleDot,
  Clock,
  Handshake,
  Hourglass,
  Mail,
  Minimize2,
  PhoneForwarded,
  PhoneMissed,
  PhoneOff,
  Swords,
  ThumbsDown,
  UserX,
  type LucideIcon,
} from 'lucide-react';

const RESULT_ICONS: Partial<Record<ResultGroupKey, LucideIcon>> = {
  meeting_booked: CalendarCheck,
  proposals_sent: CalendarRange,
  info_mail: Mail,
  callback: PhoneForwarded,
  waiting: Hourglass,
  later: Clock,
  no_need: ThumbsDown,
  has_partner: Handshake,
  internal_group: Building2,
  too_small: Minimize2,
  do_not_contact: Ban,
  competitor: Swords,
  wrong_person: UserX,
  wrong_number: PhoneOff,
  not_reached: PhoneMissed,
};

export function resultIcon(key: string | null | undefined): LucideIcon {
  return (key && RESULT_ICONS[key as ResultGroupKey]) || CircleDot;
}
