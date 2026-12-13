import { ReactQueryDevtools } from "@tanstack/react-query-devtools";

import Header from "@/components/header";

export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid h-svh grid-rows-[auto_1fr]">
      <Header />
      {children}
      <ReactQueryDevtools />
    </div>
  );
}
