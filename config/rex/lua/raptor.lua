-- Standalone Rex-native session/project launcher. No Raptor binary or legacy state.
-- dofile("/path/to/raptor.lua").setup{ zoxide = "/path/to/zoxide" }
-- Bind named actions directly: raptor_lua (switch), raptor_lua_open (project).
local M = {}
local config = {
	zoxide = "zoxide",
	git = "git",
	wt = "wt",
	uuidgen = "uuidgen",
	shell = os.getenv("SHELL") or "/bin/sh",
	worktree_path_prefix = "",
}
local remembered = {}
local previous_session = {}
local home = os.getenv("HOME") or ""
local state_home = os.getenv("XDG_STATE_HOME")
if not state_home or state_home == "" then
	state_home = home .. "/.local/state"
end
config.pins_file = state_home .. "/rex/raptor-pins.json"

local function fail(message)
	error("raptor_lua: " .. tostring(message), 0)
end
local function call(method, args)
	local value, err = rex.call(method, args)
	if value == nil then
		fail(err or (method .. " failed"))
	end
	return value
end
local function exec(argv, options)
	options = options or {}
	options.timeout = options.timeout or 5
	return rex.exec(argv, options)
end
local function text(value)
	return (value or ""):gsub("[%z\1-\31\127]", " ")
end
local function short(path)
	if home ~= "" and path:sub(1, #home + 1) == home .. "/" then
		return "~" .. path:sub(#home + 1)
	end
	return path
end
local function basename(path)
	return path:match("([^/]+)/*$") or path
end
local function sessions()
	return call("session.list", {}).sessions or {}
end
local function canonical(path, base)
	if type(path) ~= "string" or path == "" or path:find("[%z\1-\31\127]") then
		fail("enter an existing directory path")
	end
	if path == "~" then
		path = home
	elseif path:sub(1, 2) == "~/" then
		path = home .. path:sub(2)
	end
	if path:sub(1, 1) ~= "/" then
		if not base then
			fail("use an absolute path or ~/path")
		end
		path = base .. "/" .. path
	end
	local exists = exec({ "test", "-d", path })
	if not exists or not exists.ok then
		fail("directory does not exist: " .. text(path))
	end
	-- Resolve symlinks without a shell. Validate first: Rex falls back from bad cwd.
	local resolved, err = exec({ "/bin/pwd", "-P" }, { cwd = path })
	if not resolved or not resolved.ok then
		fail(err or "cannot resolve directory")
	end
	local result = (resolved.stdout or ""):gsub("\r?\n$", "")
	if result:sub(1, 1) ~= "/" or result:find("[%z\1-\31\127]") then
		fail("invalid directory path")
	end
	return result
end
local function cwd(session_id, block_id)
	if not block_id then
		return nil
	end
	local result = rex.call("block.method", {
		session_id = session_id,
		block_id = block_id,
		method = "process",
	})
	return result and ((result.foreground and result.foreground.cwd) or (result.child and result.child.cwd))
end
local function warn(message)
	rex.log("warn", "raptor_lua: " .. tostring(message))
end

-- Known project paths come from live terminal working directories and this
-- prototype's remembered destinations. Names alone never establish identity.
local function open_projects(live)
	local opened = {}
	for _, session in ipairs(live) do
		local view = rex.call("session.view", { session_id = session.session_id })
		for _, window in ipairs(view and view.windows or {}) do
			local blocks = {}
			if window.focused_block_id then
				blocks[window.focused_block_id] = true
			end
			for _, layer in ipairs(window.layers or {}) do
				for _, block in ipairs(layer.blocks or {}) do
					if block.block_id then
						blocks[block.block_id] = true
					end
				end
			end
			for block_id in pairs(blocks) do
				local path = cwd(session.session_id, block_id)
				if path and path:sub(1, 1) == "/" then
					opened[path:gsub("/+$", "") .. "/"] =
						{ session_id = session.session_id, window_id = window.window_id }
				end
			end
			for path, saved in pairs(remembered) do
				if saved.session_id == session.session_id and saved.window_id == window.window_id then
					opened[path:gsub("/+$", "") .. "/"] = saved
				end
			end
		end
	end
	return opened
end

local function load_pins()
	local file, err, code = io.open(config.pins_file, "r")
	if not file then
		if code == 2 or (err and err:lower():find("no such file", 1, true)) then
			return {}
		end
		fail("cannot read pins: " .. tostring(err))
	end
	local contents = file:read("*a")
	file:close()
	local ok, state = pcall(rex.json.decode, contents or "")
	if not ok or type(state) ~= "table" or state.version ~= 1 or type(state.sessions) ~= "table" then
		fail("invalid pin state; inspect " .. config.pins_file)
	end
	for id, pinned in pairs(state.sessions) do
		if type(id) ~= "string" or pinned ~= true then
			fail("invalid pin state; inspect " .. config.pins_file)
		end
	end
	local recent = state.recent or {}
	if type(recent) ~= "table" then
		fail("invalid session history; inspect " .. config.pins_file)
	end
	local seen = {}
	for index, id in pairs(recent) do
		if type(index) ~= "number" or index < 1 or index % 1 ~= 0 or index > #recent
			or type(id) ~= "string" or seen[id] then
			fail("invalid session history; inspect " .. config.pins_file)
		end
		seen[id] = true
	end
	return state.sessions, recent
end
local function save_pins(pins, recent)
	local payload, encode_error = rex.json.encode({ version = 1, sessions = pins, recent = recent or {} })
	if not payload then
		fail("cannot encode pins: " .. tostring(encode_error))
	end
	local dir = config.pins_file:match("^(.*)/[^/]+$") or "."
	local made, mkdir_error = exec({ "mkdir", "-p", dir })
	if not made or not made.ok then
		fail(mkdir_error or "cannot create pin state directory")
	end
	-- Stage beside the destination so rename is atomic and failed saves preserve it.
	local temporary = config.pins_file .. ".tmp-" .. os.time() .. "-" .. math.random(1, 1000000000)
	local file, open_error = io.open(temporary, "w")
	if not file then
		fail("cannot save pins: " .. tostring(open_error))
	end
	local wrote, write_error = file:write(payload .. "\n")
	local closed, close_error = file:close()
	if not wrote or not closed then
		os.remove(temporary)
		fail("cannot save pins: " .. tostring(write_error or close_error))
	end
	local renamed, rename_error = os.rename(temporary, config.pins_file)
	if not renamed then
		os.remove(temporary)
		fail("cannot save pins: " .. tostring(rename_error))
	end
end
local function session_entries(ctx, live, pins, recent)
	local entries, ordered, ranks = {}, {}, {}
	for index, id in ipairs(recent or {}) do
		ranks[id] = index
	end
	for index, session in ipairs(live) do
		ordered[index] = { session = session, index = index }
	end
	-- Most recently selected first; unknown sessions retain Rex's order.
	table.sort(ordered, function(a, b)
		local ar, br = ranks[a.session.session_id] or math.huge, ranks[b.session.session_id] or math.huge
		if ar ~= br then return ar < br end
		return a.index < b.index
	end)
	-- Pins remain ahead of unpinned sessions; recency orders both groups.
	for _, pinned_group in ipairs({ true, false }) do
		for _, item in ipairs(ordered) do
			local session = item.session
			local pinned = pins[session.session_id] == true
			if pinned == pinned_group then
				entries[#entries + 1] = {
					kind = "session",
					session_id = session.session_id,
					title = text(session.label or session.session_id),
					detail = session.session_id == ctx.session_id and "Current" or nil,
					icon = pinned and "star" or nil,
				}
			end
		end
	end
	return entries
end

local function catalog(ctx, mode)
	local entries, seen = {}, {}
	local live = sessions()
	if mode == "sessions" then
		return session_entries(ctx, live, load_pins())
	end
	local opened = open_projects(live)
	local result, err = exec({ config.zoxide, "query", "--list" })
	if result and result.ok then
		for path in (result.stdout or ""):gmatch("[^\r\n]+") do
			local key = path:gsub("/+$", "") .. "/"
			if path:sub(1, 1) == "/" and not path:find("[%z\1-\31\127]") and not seen[key] and not opened[key] then
				seen[key] = true
				entries[#entries + 1] = {
					kind = "dir",
					path = path,
					title = text(basename(path)),
					subtitle = short(path),
				}
			end
		end
	elseif not result or result.code ~= 1 then
		warn(err or (result and result.stderr) or "zoxide unavailable; type a directory path instead")
	end
	return entries
end

local function select_session(ctx, id, window_id)
	-- Queue on this action's client, rather than invoking a nested CLI action.
	rex.client.queue("session.select", { session_id = id, window_id = window_id })
	if ctx.client_id and ctx.session_id and ctx.session_id ~= id then
		previous_session[ctx.client_id] = ctx.session_id
	end
	-- Persist only explicit navigation, never merely opening/cancelling a picker.
	-- History is best effort: a storage failure must not undo navigation.
	local ok, err = pcall(function()
		local pins, recent = load_pins()
		local updated = { id }
		for _, previous in ipairs(recent or {}) do
			if previous ~= id and #updated < 2000 then updated[#updated + 1] = previous end
		end
		save_pins(pins, updated)
	end)
	if not ok then warn("could not save session history: " .. tostring(err)) end
	return { session_id = id, window_id = window_id }
end
local function switch_last(ctx)
	if ctx.server or not ctx.client_id or not ctx.session_id then
		return
	end
	local id = previous_session[ctx.client_id]
	if not id or id == ctx.session_id then
		return
	end
	for _, session in ipairs(sessions()) do
		if session.session_id == id then
			return select_session(ctx, id)
		end
	end
	previous_session[ctx.client_id] = nil
end
local function open_directory(ctx, path)
	path = canonical(path, cwd(ctx.session_id, ctx.block_id))
	local live = sessions()
	-- Recheck after the prompt: a project might have opened while it was visible.
	local existing = open_projects(live)[path:gsub("/+$", "") .. "/"]
	if existing then
		remembered[path] = existing
		return select_session(ctx, existing.session_id, existing.window_id)
	end
	local created = call("session.create", {
		label = text(basename(path)):sub(1, 128),
		initial_windows = {
			{
				window_label = "shell",
				layout = rex.layout.block({
					flavor = "com.superlogical.terminal.shell",
					options = { cwd = path },
				}),
			},
		},
	})
	if not created.session_id then
		fail("session creation returned no identity; inspect Rex before retrying")
	end
	local window_id = created.initial_windows and created.initial_windows[1] and created.initial_windows[1].window_id
	remembered[path] = { session_id = created.session_id, window_id = window_id }
	local added, err = exec({ config.zoxide, "add", "--", path })
	if not added or not added.ok then
		warn(err or "could not update zoxide")
	end
	return select_session(ctx, created.session_id, window_id)
end
local function guard(ctx)
	if ctx.server then
		fail("this prototype only opens sessions on the local Rex server")
	end
	if not ctx.client_id then
		fail("run from a connected Rex app")
	end
	if not rex.ui or not rex.ui.pick then
		fail("requires Rex native UI (API revision 17+)")
	end
end
local function manage_pins(ctx)
	local live = sessions()
	local pins, recent = load_pins()
	if #live > 2000 then
		fail("too many sessions to edit pins in one native picker")
	end
	local rows, offered = {}, {}
	for _, entry in ipairs(session_entries(ctx, live, pins, recent)) do
		offered[entry.session_id] = true
		rows[#rows + 1] = {
			id = entry.session_id,
			title = entry.title,
			detail = entry.detail,
			icon = entry.icon,
			selected = pins[entry.session_id] == true,
		}
	end
	local selected, why, detail = rex.ui.pick({
		title = "Manage pins",
		placeholder = "Select sessions to pin",
		items = rows,
		multiple = true,
		confirm = "Save pins",
	})
	if selected == nil then
		if why ~= "cancelled" then
			fail(tostring(why) .. " " .. (detail or ""))
		end
		return
	end
	if type(selected) ~= "table" then
		fail("invalid pin selection")
	end
	local active, updated = {}, {}
	for _, session in ipairs(sessions()) do
		active[session.session_id] = true
	end
	for _, id in ipairs(selected) do
		if not offered[id] then
			fail("unknown session in pin selection")
		end
		if active[id] then
			updated[id] = true
		end
	end
	-- Re-read history: another action may have navigated while this prompt was open.
	local _, latest_recent = load_pins()
	save_pins(updated, latest_recent)
end

local function confirm_close()
	local choice, why, detail = rex.ui.pick({
		title = "Close current session?",
		placeholder = "Closing stops programs in all its panes",
		items = { { id = "close", title = "Close session" } },
	})
	if choice == nil and why ~= "cancelled" then
		fail(tostring(why) .. " " .. (detail or ""))
	end
	if choice == "close" then
		rex.client.queue("session.close")
		return true
	end
	return false
end

local function run(ctx, mode)
	guard(ctx)
	while true do
		local entries = catalog(ctx, mode)
		local rows, by_id = {}, {}
		local limit = mode == "sessions" and (ctx.session_id and 1998 or 1999) or 2000
		for index, entry in ipairs(entries) do
			if index > limit then
				warn("showing the first " .. limit .. " results")
				break
			end
			local id = "row:" .. index
			by_id[id] = entry
			rows[#rows + 1] = {
				id = id,
				title = entry.title,
				subtitle = entry.subtitle,
				detail = entry.detail,
				icon = entry.icon,
			}
		end
		if mode == "sessions" then
			rows[#rows + 1] = { id = "manage-pins", title = "Manage pins…" }
			if ctx.session_id then
				rows[#rows + 1] = { id = "close-session", title = "Close current session…" }
			end
		end
		local choice, why, detail = rex.ui.pick({
			title = mode == "sessions" and "Switch session" or "Open project",
			placeholder = mode == "sessions" and "Find an open session" or "Find a project or type ~/path",
			items = rows,
			allow_other = mode == "projects",
		})
		if choice == nil then
			if why ~= "cancelled" then
				fail(tostring(why) .. " " .. (detail or ""))
			end
			return
		end
		if mode == "sessions" and choice == "manage-pins" then
			manage_pins(ctx)
		elseif mode == "sessions" and ctx.session_id and choice == "close-session" then
			if confirm_close() then
				return
			end
		else
			if type(choice) == "table" then
				if mode ~= "projects" then
					fail("choose an open session")
				end
				return open_directory(ctx, choice.text)
			end
			local entry = by_id[choice]
			if not entry then
				fail("unknown selection")
			end
			if entry.kind == "dir" then
				return open_directory(ctx, entry.path)
			end
			for _, session in ipairs(sessions()) do
				if session.session_id == entry.session_id then
					return select_session(ctx, entry.session_id, entry.window_id)
				end
			end
			fail("session has closed; reopen the picker")
		end
	end
end

local function git(repo, ...)
	local argv = { config.git, "-C", repo }
	for _, value in ipairs({ ... }) do
		argv[#argv + 1] = value
	end
	local result, err = exec(argv)
	if not result then
		fail(err or "could not start git")
	end
	return result
end
local function checked_output(result, message)
	if not result.ok then
		fail(message .. ": " .. text(result.stderr or ""))
	end
	return (result.stdout or ""):gsub("\r?\n$", "")
end
local function branch_exists(repo, branch)
	local result = git(repo, "show-ref", "--verify", "--quiet", "refs/heads/" .. branch)
	if result.ok then
		return true
	end
	if result.code ~= 1 then
		fail("could not check branch: " .. text(result.stderr or ""))
	end
	return false
end
local function create_worktree(ctx, named)
	guard(ctx)
	local origin = cwd(ctx.session_id, ctx.block_id)
	if not origin then
		fail("cannot determine the origin pane's working directory")
	end
	origin = canonical(origin)
	local repo = checked_output(git(origin, "rev-parse", "--show-toplevel"), "not a Git working tree")
	if repo == "" then
		fail("not a Git working tree")
	end
	-- Freeze the originating checkout's HEAD, not Worktrunk's default branch.
	local base = checked_output(git(repo, "rev-parse", "--verify", "HEAD^{commit}"), "HEAD has no commit")
	if not base:match("^%x+$") then
		fail("invalid HEAD commit")
	end
	local available, err = exec({ config.wt, "--version" })
	if not available or not available.ok then
		fail(err or "Worktrunk (wt) is unavailable")
	end
	local branch
	if named then
		local why, detail
		branch, why, detail = rex.ui.input({
			title = "New worktree · " .. text(basename(repo)),
			placeholder = "Branch name",
			confirm = "Create worktree",
		})
		if branch == nil then
			if why ~= "cancelled" then
				fail(tostring(why) .. " " .. (detail or ""))
			end
			return
		end
		branch = branch:gsub("^%s+", ""):gsub("%s+$", "")
		if branch == "" then
			return
		end
		if branch:sub(1, 1) == "-" or branch == "@" or branch:find("[%z\1-\31\127]") then
			fail("invalid branch name")
		end
		local validated = checked_output(git(repo, "check-ref-format", "--branch", branch), "invalid branch name")
		if validated ~= branch then
			fail("use a literal branch name, not a checkout shortcut")
		end
		if branch_exists(repo, branch) then
			fail("branch already exists: " .. text(branch))
		end
	else
		for _ = 1, 8 do
			local result, random_error = exec({ config.uuidgen })
			if not result or not result.ok then
				fail(random_error or "cannot generate a random branch name")
			end
			local uuid = (result.stdout or ""):gsub("[\r\n]", ""):lower()
			if not uuid:match("^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$") then
				fail("invalid random identifier")
			end
			local candidate = "task-" .. uuid:sub(1, 8)
			if not branch_exists(repo, candidate) then
				branch = candidate
				break
			end
		end
		if not branch then
			fail("could not find an unused random branch name")
		end
	end
	local command = {
		config.wt,
		"-C",
		repo,
		"switch",
		"--create",
		"--no-cd",
		"--base",
		base,
		"--execute",
		config.shell,
		branch,
	}
	if config.worktree_path_prefix ~= "" then
		-- Hooks run before the interactive shell can activate its tools.
		local path = os.getenv("PATH")
		table.insert(command, 1, "PATH=" .. config.worktree_path_prefix .. (path and path ~= "" and ":" .. path or ""))
		table.insert(command, 1, "/usr/bin/env")
	end
	-- Worktrunk owns creation, path templates and approvals. Run it in the new
	-- terminal, never a hidden rex.exec: hook output/errors stay visible. Only
	-- success starts a shell in the destination; failed panes remain readable.
	local created = call("session.create", {
		label = text(basename(repo) .. " · " .. branch):sub(1, 128),
		initial_windows = {
			{
				window_label = branch:sub(1, 128),
				layout = rex.layout.block({
					flavor = "com.superlogical.terminal.shell",
					options = {
						cwd = repo,
						shell = "none",
						exit = { on_completion = false },
						command = command,
					},
				}),
			},
		},
	})
	if not created.session_id then
		fail("session creation returned no identity; inspect Rex before retrying")
	end
	local window_id = created.initial_windows and created.initial_windows[1] and created.initial_windows[1].window_id
	return select_session(ctx, created.session_id, window_id)
end

rex.action({
	name = "raptor_lua_worktree_instant",
	title = "Raptor Lua: Instant Worktree",
	category = "Navigate",
	description = "Create a random task branch from this pane's HEAD, then open a session. Worktrunk hooks run visibly.",
	run = function(ctx)
		return create_worktree(ctx, false)
	end,
})
rex.action({
	name = "raptor_lua_worktree_named",
	title = "Raptor Lua: New Worktree…",
	category = "Navigate",
	description = "Name a new worktree branch from this pane's HEAD, then open a session.",
	run = function(ctx)
		return create_worktree(ctx, true)
	end,
})

rex.action({
	name = "raptor_lua",
	title = "Raptor Lua: Switch Session…",
	category = "Navigate",
	description = "Switch to a live session. No directories or session creation.",
	run = function(ctx)
		return run(ctx, "sessions")
	end,
})
rex.action({
	name = "raptor_lua_last",
	title = "Raptor Lua: Last Session",
	category = "Navigate",
	description = "Toggle back to the session left by the last Raptor Lua switch.",
	run = switch_last,
})
rex.action({
	name = "raptor_lua_open",
	title = "Raptor Lua: Open Project…",
	category = "Navigate",
	description = "Open a zoxide directory as a session, excluding known open project paths.",
	run = function(ctx)
		return run(ctx, "projects")
	end,
})
function M.setup(options)
	for key, value in pairs(options or {}) do
		if config[key] == nil then
			fail("unknown option " .. tostring(key))
		end
		if type(value) ~= "string" or value == "" then
			fail(key .. " must be a non-empty string")
		end
		config[key] = value
	end
	return M
end
return M
