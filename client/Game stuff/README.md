# Maze playtest

Run from the repository root in PowerShell:

```powershell
cd client
npm.cmd install --no-package-lock
npm.cmd run dev
```

Open [the maze playtest](http://localhost:5173/Game%20stuff/) on the port Vite prints. Click **Start playtest**, use **WASD** to move and the mouse to look, hold **Left Shift** to sprint, and press **Esc** to release the mouse. After stamina runs out, release **Left Shift** and press it again once stamina has started to refill. A browser with WebGL 2 and pointer lock can run the playtest without the multiplayer stack.

Edit `layout.js` to change the maze. Use `#` for walls and `.` for walkable cells, keep the rows the same length, and surround the layout with walls. Player and enemy spawns are selected when the page loads. Adjust the dimensions in `maze.js`, including the wall height that sets the ceiling height. Corridor width must exceed wall thickness. Set walking and sprint speeds in meters per second and stamina timings in seconds in `sprint.js`.

On a first meeting, the mimicserver/auth/index.js may step back to give you space. It generally follows from a distance, with occasional social gestures. After 5–15 seconds in disguise, it closes the gap and usually reveals itself within 1.5 m. It may wait briefly for you to look away before revealing. After five extra seconds it can start a normal chase from farther away if it can see you. If it catches you, choose **Retry** to reset both spawns. Adjust speeds, distances, and timers in `enemy.js`.

The upper-right developer minimap shows both positions, the enemy's remaining route and destination in yellow, and live movement and state diagnostics. Press **Esc** to release the mouse and use **Force state**, **Force mimic action**, **Automatic**, **Freeze enemy**, or **Reset spawns**. Click **Start playtest** to resume. A forced action waits if it has no safe route. Reset also restores full stamina and returns the enemy to automatic and unfrozen mode. Set `minimapEnabled` to `false` in `minimap.js` to disable the whole developer panel.

Within 5 m and in sight, the mimic usually echoes a clear back-and-forth jiggle. Its reply may miss a reversal, drop a tap, or add one. It rarely initiates a short test gesture after meeting you. The panel lists detected patterns and the reason for its latest action or state change. You can force any interaction from **Force mimic action**. A developer-forced chase lets you inspect the behavior without ending the run.

W/S, A/D, and combined WASD gestures use normalized keyboard movement. **Copying** replays recent input, including diagonals and short pauses, with a small delay and variation. While following, the mimic may take a short step sideways. It can settle its aim on a stationary player and still glance toward nearby corridors. Starting a sprint nearby or closing the gap quickly can draw its attention back. The panel shows the movement and look headings and the last reactive glance.

To escape a chase, break line of sight for at least 3 seconds and put at least 12 m of maze route between you and the mimic. The mimic searches near your last sighting for 8–12 seconds. The purple ring marks that position on the minimap. If it sees you, it resumes chasing. If the search runs out, it goes back to approaching. Tune social interactions in `social.js` and search thresholds and timings in `search.js`.

Run the layout, collision, stamina, enemy, and minimap tests from the repository root:

```powershell
node --test "client/Game stuff/*.test.js"
```

For a browser check, start the playtest, move through intersections, and watch both dots track the corridors. Stop long enough for the mimic to reach you through the maze. Watch its state change, then break line of sight during the chase and check that it follows around the corner.
