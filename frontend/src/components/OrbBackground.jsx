import Orb from "./Orb";

const ORB_COLORS = ["#0066cc", "#2997ff", "#0071e3"];

export default function OrbBackground({ onFailure }) {
  return (
    <Orb
      colors={ORB_COLORS}
      backgroundColor="#f5f5f7"
      hue={0}
      size={2.4}
      glow={1.05}
      bleed={0.6}
      wobble={0.6}
      highlight={0.5}
      trail={0}
      speed={0.12}
      hoverIntensity={0.45}
      rotateOnHover={false}
      forceHoverState={false}
      followCursor={true}
      clickPulse={false}
      interactive={true}
      onFailure={onFailure}
      intro={false}
      opacity={0.85}
      dpr={1.5}
      className="h-full w-full"
    />
  );
}
