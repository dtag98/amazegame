# Amaze Game

[Play the deployed game](https://amazegame.onrender.com/)

## Run locally

1. Install Docker with Docker Compose.
2. In the repository root, copy [`.env.example`](.env.example) to `.env`. Set unique values for `POSTGRES_PASSWORD` and `APP_DB_PASSWORD`. Keep `PUBLIC_ORIGIN=http://localhost:8080` for local grading.
3. From the repository root, run:

   ```sh
   docker compose up --build
   ```

4. Open [http://localhost:8080](http://localhost:8080). Create an account, sign in, and select **Connect to Game**. Join or create a lobby. When the host selects **Start Game**, the maze opens for everyone. Use WASD to move and click the maze for mouse look. Press F to toggle fullscreen or Esc to exit it.

[`docker-compose.yml`](docker-compose.yml) starts Nginx, authentication, the game server, and PostgreSQL. Nginx runs inside Docker Compose and serves the app on port **8080**. Compose automatically loads [`nginx/default.conf`](nginx/default.conf) into the Nginx container to route web, authentication, and WebSocket requests.

## Objective 4

What we built was a 3d first person maze with an entity inside. Players are meant to aimlessly roam around and survive as long as possible until everyone dies and another round is started. There is a mimic within the game the looks like all the players and has different states to try to lure players into trusting it just so it can kill them. It can do so by using the voice chat we implemented, copying any voice clips a player uses and trying to bait players. It has spatial audio as well to make it more effective so you can try to pinpoint the direction. 
