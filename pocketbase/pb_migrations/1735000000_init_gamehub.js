/// <reference path="../pb_data/types.d.ts" />
// Automatic MYGameHub schema migration for PocketBase (v0.25+)
// Creates: game_saves, leaderboards, play_sessions, and extends users with library, favorites & hub_settings.

migrate((app) => {
  // 1. Extend built-in "users" collection with library, favorites & hub_settings JSON fields
  const users = app.findCollectionByNameOrId("users");
  if (users) {
    if (!users.fields.getByName("library")) {
      users.fields.add(new JSONField({ name: "library", maxSize: 100000 }));
    }
    if (!users.fields.getByName("favorites")) {
      users.fields.add(new JSONField({ name: "favorites", maxSize: 100000 }));
    }
    if (!users.fields.getByName("hub_settings")) {
      users.fields.add(new JSONField({ name: "hub_settings", maxSize: 100000 }));
    }
    app.save(users);
  }

  // 2. Collection: game_saves (Cloud Saves per user & game)
  try {
    app.findCollectionByNameOrId("game_saves");
  } catch {
    const saves = new Collection({
      name: "game_saves",
      type: "base",
      listRule: "@request.auth.id != '' && user = @request.auth.id",
      viewRule: "@request.auth.id != '' && user = @request.auth.id",
      createRule: "@request.auth.id != '' && @request.body.user = @request.auth.id",
      updateRule: "@request.auth.id != '' && user = @request.auth.id",
      deleteRule: "@request.auth.id != '' && user = @request.auth.id"
    });
    saves.fields.add(new RelationField({ name: "user", collectionId: users.id, maxSelect: 1, required: true, cascadeDelete: true }));
    saves.fields.add(new TextField({ name: "game_id", required: true, min: 1, max: 64 }));
    saves.fields.add(new JSONField({ name: "payload", required: true, maxSize: 2000000 }));
    saves.indexes = ["CREATE UNIQUE INDEX idx_game_saves_user_game ON game_saves (user, game_id)"];
    app.save(saves);
  }

  // 3. Collection: leaderboards (Global rankings per game)
  try {
    app.findCollectionByNameOrId("leaderboards");
  } catch {
    const lb = new Collection({
      name: "leaderboards",
      type: "base",
      listRule: "",
      viewRule: "",
      createRule: "@request.auth.id != '' && @request.body.user = @request.auth.id",
      updateRule: "@request.auth.id != '' && user = @request.auth.id",
      deleteRule: "@request.auth.id != '' && user = @request.auth.id"
    });
    lb.fields.add(new RelationField({ name: "user", collectionId: users.id, maxSelect: 1, required: true, cascadeDelete: true }));
    lb.fields.add(new TextField({ name: "player_name", required: true, min: 1, max: 48 }));
    lb.fields.add(new TextField({ name: "game_id", required: true, min: 1, max: 64 }));
    lb.fields.add(new NumberField({ name: "score", required: true, min: 0 }));
    lb.fields.add(new TextField({ name: "medal", max: 12 }));
    lb.fields.add(new TextField({ name: "difficulty", max: 24 }));
    lb.indexes = [
      "CREATE UNIQUE INDEX idx_lb_user_game ON leaderboards (user, game_id)",
      "CREATE INDEX idx_lb_game_score ON leaderboards (game_id, score DESC)"
    ];
    app.save(lb);
  }

  // 4. Collection: play_sessions (Telemetry & play history)
  try {
    app.findCollectionByNameOrId("play_sessions");
  } catch {
    const sess = new Collection({
      name: "play_sessions",
      type: "base",
      listRule: "@request.auth.id != '' && user = @request.auth.id",
      viewRule: "@request.auth.id != '' && user = @request.auth.id",
      createRule: "@request.auth.id != '' && @request.body.user = @request.auth.id",
      updateRule: null,
      deleteRule: null
    });
    sess.fields.add(new RelationField({ name: "user", collectionId: users.id, maxSelect: 1, required: true, cascadeDelete: true }));
    sess.fields.add(new TextField({ name: "game_id", required: true, min: 1, max: 64 }));
    sess.fields.add(new NumberField({ name: "duration_sec", min: 0 }));
    sess.indexes = ["CREATE INDEX idx_sessions_game ON play_sessions (game_id)"];
    app.save(sess);
  }
}, (app) => {
  for (const name of ["play_sessions", "leaderboards", "game_saves"]) {
    try {
      const col = app.findCollectionByNameOrId(name);
      if (col) app.delete(col);
    } catch {}
  }
});
