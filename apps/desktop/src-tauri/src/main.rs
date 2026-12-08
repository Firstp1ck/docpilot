// Release builds are GUI programs: as console programs, Windows opened a terminal beside the app
// and every CLI it started shared that terminal.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    docpilot_lib::run();
}
