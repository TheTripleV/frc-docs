// The controls tuning simulations (formerly the controls_js_sim Sphinx extension).
// The sources are classic scripts sharing globals; they are concatenated in
// dependency order into _static/pid-tune.js by src/pages/_static/pid-tune.js.ts.
import fs from "node:fs";
import path from "node:path";

// resolved from the project root: this module is bundled by Vite at build time
const root = path.resolve(process.cwd(), "src/sims/controls");
const FOLDER_INCS = ["fastchart", "utils", "base", "plant", "visualization", "sim", "."];

export function bundleSims() {
  let out = "";
  for (const folder of FOLDER_INCS) {
    const dir = path.join(root, folder);
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".js")).sort()) {
      out += `\n// ---- ${folder}/${f}\n` + fs.readFileSync(path.join(dir, f), "utf8") + "\n";
    }
  }
  return out;
}

/** Standalone, iframe-able simulation pages: slug -> [title, js class, strategy]. */
export const STANDALONE_SIMS = {
  "flywheel-bangbang": ["Flywheel Bang-Bang Control", "FlywheelBangBang", null],
  "flywheel-feedforward": ["Flywheel Feedforward Control", "FlywheelPIDF", "feedforward"],
  "flywheel-feedback": ["Flywheel Feedback Control", "FlywheelPIDF", "feedback"],
  "flywheel-combined": ["Flywheel Combined Control", "FlywheelPIDF", "both"],
  "turret-feedforward": ["Turret Feedforward Control", "TurretPIDF", "feedforward"],
  "turret-feedback": ["Turret Feedback Control", "TurretPIDF", "feedback"],
  "turret-combined": ["Turret Combined Control", "TurretPIDF", "both"],
  "vertical-arm-feedforward": ["Vertical Arm Feedforward Control", "VerticalArmPIDF", "feedforward"],
  "vertical-arm-feedback": ["Vertical Arm Feedback Control", "VerticalArmPIDF", "feedback"],
  "vertical-arm-combined": ["Vertical Arm Combined Control", "VerticalArmPIDF", "both"],
  "elevator-feedback": ["Elevator Feedback Control", "VerticalElevatorPIDF", "feedback"],
  "elevator-combined": ["Elevator Combined Control", "VerticalElevatorPIDF", "both"],
};
