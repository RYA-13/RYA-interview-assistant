import { MainApp } from "./app/MainApp";
import { OverlayApp } from "./overlay/OverlayApp";

export function App() {
  const params = new URLSearchParams(window.location.search);
  const windowKind = params.get("window");

  if (windowKind === "overlay") {
    return <OverlayApp />;
  }

  return <MainApp />;
}

export default App;
