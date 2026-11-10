-- Milestone I schema PROPOSAL v1. Not an installed migration; fresh database only.
-- 依据现有架构契约提出的实现建议，尚未作为团队最终接口定稿。
-- 仅用于创建一个新数据库；已有数据库需要按版本编写迁移。
-- 每次打开连接均应在事务外启用 foreign_keys。
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

BEGIN;

-- 工作区可先在本机建立，不要求已经登录。
CREATE TABLE workspaces (
    workspace_id TEXT PRIMARY KEY NOT NULL,
    account_user_id TEXT,
    label TEXT NOT NULL,
    created_at TEXT NOT NULL
);

-- 文件本体在持久文件目录或云对象存储；本表登记资源和位置。
-- local_relative_path 仅供本机使用，禁止放进云同步载荷。
-- object_key 是存储对象标识，不是公开 URL，也不是签名下载链接。
CREATE TABLE assets (
    asset_id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'worldMap', 'mapPreview', 'modelWeights')),
    content_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
    sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
    width_px INTEGER CHECK (width_px IS NULL OR width_px > 0),
    height_px INTEGER CHECK (height_px IS NULL OR height_px > 0),
    duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
    locator_kind TEXT CHECK (locator_kind IN ('relativePath', 'nativeArchive')),
    local_relative_path TEXT,
    native_map_id TEXT,
    native_part TEXT CHECK (native_part IN ('worldMap', 'reference')),
    object_key TEXT,
    created_at TEXT NOT NULL,
    CHECK (CASE
        WHEN locator_kind IS NULL THEN
            local_relative_path IS NULL AND native_map_id IS NULL AND native_part IS NULL
        WHEN locator_kind = 'relativePath' THEN
            local_relative_path IS NOT NULL AND length(local_relative_path) > 0
            AND native_map_id IS NULL AND native_part IS NULL
        WHEN locator_kind = 'nativeArchive' THEN
            local_relative_path IS NULL AND native_map_id IS NOT NULL
            AND native_part IS NOT NULL
            AND ((native_part = 'worldMap' AND kind = 'worldMap')
              OR (native_part = 'reference' AND kind = 'mapPreview'))
        ELSE 0 END),
    UNIQUE (workspace_id, asset_id),
    FOREIGN KEY (workspace_id) REFERENCES workspaces(workspace_id)
);

-- 项目先创建，head_revision_id 可为空；保存后再指向某个正式版本。
CREATE TABLE projects (
    project_id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    source_asset_id TEXT,
    head_revision_id TEXT,
    sync_mode TEXT NOT NULL CHECK (sync_mode IN ('localOnly', 'cloud')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    UNIQUE (workspace_id, project_id),
    FOREIGN KEY (workspace_id) REFERENCES workspaces(workspace_id),
    FOREIGN KEY (workspace_id, source_asset_id)
        REFERENCES assets(workspace_id, asset_id),
    FOREIGN KEY (project_id, head_revision_id)
        REFERENCES lighting_revisions(project_id, revision_id)
        DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE presets (
    preset_id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    head_preset_revision_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    UNIQUE (workspace_id, preset_id),
    FOREIGN KEY (workspace_id) REFERENCES workspaces(workspace_id),
    FOREIGN KEY (preset_id, head_preset_revision_id)
        REFERENCES preset_revisions(preset_id, preset_revision_id)
        DEFERRABLE INITIALLY DEFERRED
);

-- 模板保存可移植意图，不复制原始照片和私人现场地图。
CREATE TABLE preset_revisions (
    preset_revision_id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL,
    preset_id TEXT NOT NULL,
    schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
    light_intents_json TEXT NOT NULL CHECK (
        CASE WHEN json_valid(light_intents_json)
             THEN json_type(light_intents_json) = 'array' ELSE 0 END
    ),
    created_at TEXT NOT NULL,
    UNIQUE (preset_id, preset_revision_id),
    UNIQUE (workspace_id, preset_revision_id),
    FOREIGN KEY (workspace_id, preset_id)
        REFERENCES presets(workspace_id, preset_id)
);

-- 现场地图由原生部分归档，本表只保存归属和文件引用。
CREATE TABLE ar_maps (
    map_id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    world_map_asset_id TEXT NOT NULL,
    map_preview_asset_id TEXT,
    format TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (project_id, map_id),
    FOREIGN KEY (workspace_id, project_id)
        REFERENCES projects(workspace_id, project_id),
    FOREIGN KEY (workspace_id, world_map_asset_id)
        REFERENCES assets(workspace_id, asset_id),
    FOREIGN KEY (workspace_id, map_preview_asset_id)
        REFERENCES assets(workspace_id, asset_id)
);

-- 每一行是一次正式保存。lights_json 是完整 LightSnapshot[]。
-- JSON 字段的完整业务结构与坐标/颜色规则仍需由服务和 Runtime 校验。
-- space 是本地索引/约束用的派生字段，不改变对外 LightSnapshot 契约。
CREATE TABLE lighting_revisions (
    revision_id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    parent_revision_id TEXT,
    source_preset_revision_id TEXT,
    map_id TEXT,
    space TEXT CHECK (space IN ('imageUV', 'arWorld')),
    schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
    lights_json TEXT NOT NULL CHECK (
        CASE WHEN json_valid(lights_json)
             THEN json_type(lights_json) = 'array' ELSE 0 END
    ),
    created_at TEXT NOT NULL,
    UNIQUE (project_id, revision_id),
    FOREIGN KEY (workspace_id, project_id)
        REFERENCES projects(workspace_id, project_id),
    FOREIGN KEY (project_id, parent_revision_id)
        REFERENCES lighting_revisions(project_id, revision_id),
    FOREIGN KEY (workspace_id, source_preset_revision_id)
        REFERENCES preset_revisions(workspace_id, preset_revision_id),
    FOREIGN KEY (project_id, map_id)
        REFERENCES ar_maps(project_id, map_id),
    CHECK (space IS NOT 'arWorld' OR map_id IS NOT NULL),
    CHECK (map_id IS NULL OR space IS 'arWorld'),
    CHECK (space IS NOT NULL OR (map_id IS NULL AND
        CASE WHEN json_valid(lights_json) THEN json_array_length(lights_json) = 0 ELSE 0 END))
);

-- 仅本地同步队列；不会把这张操作队列表原样复制到云数据库。
CREATE TABLE sync_operations (
    op_id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    target_revision_id TEXT,
    base_remote_version TEXT,
    depends_on_asset_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (
        CASE WHEN json_valid(depends_on_asset_ids_json)
             THEN json_type(depends_on_asset_ids_json) = 'array' ELSE 0 END
    ),
    kind TEXT NOT NULL CHECK (kind IN ('upsert', 'delete')),
    state TEXT NOT NULL CHECK (state IN ('pending', 'syncing', 'synced', 'conflict', 'failed')),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    last_error_code TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (workspace_id, project_id)
        REFERENCES projects(workspace_id, project_id),
    FOREIGN KEY (project_id, target_revision_id)
        REFERENCES lighting_revisions(project_id, revision_id)
);

CREATE TRIGGER lighting_revisions_no_update
BEFORE UPDATE ON lighting_revisions
BEGIN
    SELECT RAISE(ABORT, 'IMMUTABLE_LIGHTING_REVISION');
END;

CREATE TRIGGER preset_revisions_no_update
BEFORE UPDATE ON preset_revisions
BEGIN
    SELECT RAISE(ABORT, 'IMMUTABLE_PRESET_REVISION');
END;

CREATE TRIGGER ar_maps_no_update
BEFORE UPDATE ON ar_maps
BEGIN
    SELECT RAISE(ABORT, 'IMMUTABLE_MAP_ARCHIVE');
END;

CREATE TRIGGER sync_operations_cloud_only
BEFORE INSERT ON sync_operations
WHEN NOT EXISTS (
    SELECT 1 FROM projects
    WHERE project_id = NEW.project_id
      AND workspace_id = NEW.workspace_id
      AND sync_mode = 'cloud'
)
BEGIN
    SELECT RAISE(ABORT, 'PROJECT_NOT_CLOUD');
END;

CREATE INDEX idx_assets_workspace_kind ON assets(workspace_id, kind, created_at DESC);
CREATE INDEX idx_projects_recent ON projects(workspace_id, deleted_at, updated_at DESC, project_id DESC);
CREATE INDEX idx_revisions_project ON lighting_revisions(project_id, created_at DESC, revision_id DESC);
CREATE INDEX idx_revisions_parent ON lighting_revisions(project_id, parent_revision_id);
CREATE INDEX idx_revisions_preset ON lighting_revisions(workspace_id, source_preset_revision_id);
CREATE INDEX idx_revisions_map ON lighting_revisions(project_id, map_id);
CREATE INDEX idx_presets_recent ON presets(workspace_id, deleted_at, updated_at DESC, preset_id DESC);
CREATE INDEX idx_preset_versions ON preset_revisions(preset_id, created_at DESC, preset_revision_id DESC);
CREATE INDEX idx_maps_project ON ar_maps(project_id, created_at DESC);
CREATE INDEX idx_sync_pending ON sync_operations(workspace_id, state, created_at);

PRAGMA user_version = 1;
COMMIT;
