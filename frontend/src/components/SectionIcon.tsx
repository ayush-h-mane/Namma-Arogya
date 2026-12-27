import {
  Activity, ArrowLeftRight, BadgeCheck, BedDouble, CalendarDays, CalendarRange,
  ChartNoAxesCombined, ClipboardCheck, ClipboardList, ContactRound, FileClock,
  FileHeart, FileText, FlaskConical, HeartPulse, Hospital, KeyRound, Landmark,
  LayoutDashboard, NotebookPen, Package, Pill, ReceiptText, ScanLine, ShieldCheck,
  ShieldPlus, Stethoscope, Users, Wallet, type LucideIcon,
} from "lucide-react";

const sections: Record<string, LucideIcon> = {
  onboard_doctor: Stethoscope, onboard_staff: Users, add_facility: Hospital,
  all: FlaskConical, ordered: ClipboardList, sample_collected: Activity, completed: BadgeCheck,
  governance: ShieldCheck, care_team: Users, profile: ContactRound, overview: LayoutDashboard, prescriptions: Pill, rx: Pill,
  appointments: CalendarDays, shifts: CalendarRange, access: FileClock, timeline: FileClock,
  encounters: Stethoscope, encounter: NotebookPen, insurance: ShieldPlus, reports: FlaskConical,
  family: Users, staff: Users, roster: Users, summary: FileHeart, history: FileText,
  tasks: ClipboardCheck, vitals: Activity, nursing: HeartPulse, handovers: ArrowLeftRight,
  inventory: Package, substitutions: ArrowLeftRight, dispensing: Pill, lookup: ScanLine,
  queue: ClipboardList, desk: ContactRound, beds: BedDouble, facilities: Hospital,
  payroll: Landmark, expenses: Wallet, financials: ChartNoAxesCombined, billing: ReceiptText,
  bills: ReceiptText, security: ShieldCheck, verifications: BadgeCheck, rbac: KeyRound,
  plans: ShieldPlus, orders: FlaskConical, v3ops: Hospital, pending: FileClock,
};

export function SectionIcon({ id }: { id: string }) {
  const Icon = sections[id] ?? LayoutDashboard;
  return <Icon size={19} strokeWidth={1.8} aria-hidden="true" />;
}
