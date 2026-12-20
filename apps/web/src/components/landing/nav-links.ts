import { anchor, sections } from "@/lib/routes";

export const navLinks = [
  { label: "Offers", href: anchor(sections.product) },
  { label: "How it works", href: anchor(sections.howItWorks) },
  { label: "Referrals", href: anchor(sections.network) },
  { label: "Sharing", href: anchor(sections.developers) },
  { label: "FAQ", href: anchor(sections.faq) },
] as const;
