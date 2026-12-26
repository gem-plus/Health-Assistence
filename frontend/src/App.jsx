import { useState } from "react";
import Chat from "./pages/Chat";
import Landing from "./pages/Landing";

function App() {
  const [view, setView] = useState("landing");

  if (view === "landing") {
    return <Landing onStart={() => setView("chat")} />;
  }

  return <Chat view={view} onViewChange={setView} />;
}

export default App;
