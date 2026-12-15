/** Fills the screen while there is no fleet to show yet. */
export function Splash({ children }: { children: React.ReactNode }) {
  return (
    <div className="voc dark grid h-svh place-items-center p-6 text-center text-sm text-muted-foreground">
      <div className="max-w-md space-y-3">{children}</div>
    </div>
  );
}
