import { ReactQueryDevtools } from "@tanstack/react-query-devtools";

import Header from "@/components/header";

export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid h-svh grid-rows-[auto_1fr]">
      <Header />
      <div className="min-h-0 overflow-y-auto">{children}</div>
      <ReactQueryDevtools />
    </div>
  );
}
