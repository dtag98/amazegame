# Maze playtest

Run from the repository root in PowerShell:

```powershell
cd client
npm.cmd install --no-package-lock
npm.cmd run dev
```

Open [the maze playtest](http://localhost:5173/Game%20stuff/) on the port Vite prints. Click **Start playtest**, use **WASD** to move and the mouse to look, hold **Left Shift** to sprint, and press **Esc** to release the mouse. After stamina runs out, release **Left Shift** and press it again once stamina has started to refill. A browser with WebGL 2 and pointer lock can run the playtest without the multiplayer stack.

Edit `layout.js` to change the maze. Use `#` for walls and `.` for walkable cells, keep the rows the same length, and surround the layout with walls. Update the spawn if its cell changes. Adjust the dimensions in `maze.js`, including the wall height that sets the ceiling height. Corridor width must exceed wall thickness. Set walking and sprint speeds in meters per second and stamina timings in seconds in `sprint.js`.

Run the layout, collision, and stamina tests from the repository root:

```powershell
node --test "client/Game stuff/*.test.js"
```
