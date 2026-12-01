# Maze playtest

Run from the repository root in PowerShell:

```powershell
cd client
npm.cmd install --no-package-lock
npm.cmd run dev
```

Open [the maze playtest](http://localhost:5173/Game%20stuff/) on the port Vite prints. Click **Start playtest**, use **WASD** to move and the mouse to look, hold **Left Shift** to sprint, and press **Esc** to release the mouse. After stamina runs out, release **Left Shift** and press it again once stamina has started to refill. A browser with WebGL 2 and pointer lock can run the playtest without the multiplayer stack.

Edit `shared/maze/layout.js` to change the maze. Use `#` for walls and `.` for walkable cells, keep the rows the same length, and surround the layout with walls. Player and enemy spawns are selected when the page loads. Adjust the dimensions in `shared/maze/maze.js`, including the wall height that sets the ceiling height. Corridor width must exceed wall thickness. Set walking and sprint speeds in meters per second and stamina timings in seconds in `shared/maze/sprint.js`.

To let the mimic hear you, select **Enable microphone** in the menu, grant permission, and hold **V** while playing. Nearby sound can draw the mimic’s attention or redirect a search. The maze measures microphone volume locally. Use **Disable microphone** in the menu to release the device.

**Let the mimic repeat my voice** saves up to four recent V presses with detectable sound anywhere in the maze. Each clip is at most three seconds and stays in the current tab’s memory. Nearby disguised mimics can play clips spatially. Press **B** while playing to test the latest clip from the mimic’s position. Move or turn while it plays. The voice fades out at 11 m, and walls muffle it. In the developer panel, **Play latest clip** previews the recording at a fixed volume and shows how many clips are saved. Turn off the option, disable the mic, reload, or close the tab to clear the clips.

The mimic gets faster in five-second steps while looking for a player. It normally enters **Cautious** at first sight and performs one movement check. Stay nearby and visible for a few seconds after the check and it enters **Trusted**. It follows off-center, may copy a clear A/D or W/S burst, and sometimes walks ahead to lead you toward a bend or dead end. An impatient mimic spends less time in disguise and can skip straight to a chase. Adjust its timing and probabilities in `shared/maze/enemy.js`.

After the disguise timer, the mimic closes in and may wait for you to look away before revealing itself. If it catches you, **Retry** resets the maze run and keeps your completed voice clips for the current tab. Developer-forced chases let you inspect movement without ending the run.

The upper-right developer minimap shows both positions, the enemy's remaining route and destination in yellow, and live movement and state diagnostics. Press **Esc** to release the mouse and use **Force state**, **Force mimic action**, **Automatic**, **Freeze enemy**, or **Reset spawns**. Click **Start playtest** to resume. A forced action waits if it has no safe route. Reset also restores full stamina and returns the enemy to automatic and unfrozen mode. Set `minimapEnabled` to `false` in `minimap.js` to disable the whole developer panel.

The panel lists detected movement patterns and the reason for its latest action or state change. You can force any interaction from **Force mimic action**.

To escape a chase, break line of sight for at least 3 seconds and put at least 12 m of maze route between you and the mimic. The mimic searches near your last sighting for 8–12 seconds. The purple ring marks that position on the minimap. If it sees you, it resumes chasing. If the search runs out, it goes back to approaching. Tune social interactions in `shared/maze/social.js` and search thresholds and timings in `shared/maze/search.js`.

Run the layout, collision, stamina, enemy, and minimap tests from the repository root:

```powershell
node --test "client/Game stuff/*.test.js"
```

For a browser check, start the playtest, move through intersections, and watch both dots track the corridors. Stop long enough for the mimic to reach you through the maze. Watch its state change, then break line of sight during the chase and check that it follows around the corner.
