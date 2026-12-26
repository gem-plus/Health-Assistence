export default function HeroFallback() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden bg-canvas-parchment"
    >
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(70% 60% at 50% 38%, rgba(0, 102, 204, 0.18) 0%, rgba(41, 151, 255, 0.10) 28%, rgba(245, 245, 247, 0.0) 72%), radial-gradient(45% 40% at 72% 62%, rgba(0, 113, 227, 0.10) 0%, rgba(245, 245, 247, 0.0) 70%)",
        }}
      />
      <div className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-canvas to-transparent" />
    </div>
  );
}
