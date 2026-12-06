-- Exercise navigation history across reloads without touching real user state.
local original_open, original_rename, original_remove = io.open, os.rename, os.remove
local path = "/test/recency.json"
local files, payloads, actions, queued, warnings = {}, {}, {}, {}, {}
local live = {
	{ session_id = "a", label = "Alpha" },
	{ session_id = "b", label = "Beta" },
	{ session_id = "c", label = "Gamma" },
}
local sequence, fail_save = 0, false
local expected, choice
io.open = function(name, mode)
	if mode == "r" then
		if not files[name] then return nil, "No such file", 2 end
		return { read = function() return files[name] end, close = function() return true end }
	end
	assert(name:sub(1, #path + 5) == path .. ".tmp-")
	return {
		write = function(_, data) files[name] = data; return true end,
		close = function() return true end,
	}
end
os.rename = function(from, to)
	if fail_save then return nil, "disk error" end
	files[to], files[from] = files[from], nil
	return true
end
os.remove = function(name) files[name] = nil; return true end
rex = {
	action = function(action) actions[action.name] = action.run end,
	log = function(_, message) warnings[#warnings + 1] = message end,
	exec = function(argv) assert(argv[1] == "mkdir"); return { ok = true } end,
	json = {
		encode = function(value)
			sequence = sequence + 1
			local key = "payload:" .. sequence
			payloads[key] = value
			return key
		end,
		decode = function(data) return assert(payloads[data:gsub("\n$", "")]) end,
	},
	call = function(method) assert(method == "session.list"); return { sessions = live } end,
	client = { queue = function(_, args) queued[#queued + 1] = args.session_id end },
	ui = { pick = function(options)
		for i, id in ipairs(expected) do
			local titles = { a = "Alpha", b = "Beta", c = "Gamma" }
			assert(options.items[i].title == titles[id], "unexpected MRU order at " .. i)
		end
		if choice then
			for i, id in ipairs(expected) do if id == choice then return "row:" .. i end end
		end
		return nil, "cancelled"
	end },
}
local function run(order, selected, current)
	expected, choice = order, selected
	-- Reload on every invocation: ordering must survive module/config reloads.
	dofile("config/rex/lua/raptor.lua").setup({ pins_file = path })
	actions.raptor_lua({ session_id = current or "a", client_id = "client" })
end
run({ "a", "b", "c" }, "b")
run({ "b", "a", "c" }, "c")
run({ "c", "b", "a" }, "b")
local saved = files[path]
run({ "b", "c", "a" }, nil, "a")
assert(files[path] == saved, "cancel/current context must not change history")
local state = rex.json.decode(files[path])
assert(table.concat(state.recent, ",") == "b,c", "repeat selection must not duplicate history")
state.sessions.a = true
run({ "a", "b", "c" }) -- Pins outrank history.
live = { live[1], live[3] }
run({ "a", "c" }) -- Closed historical sessions don't produce rows.
fail_save = true
run({ "a", "c" }, "c")
assert(queued[#queued] == "c" and files[path] == saved, "failed history write must preserve navigation/state")
assert(#warnings == 1)
for name in pairs(files) do assert(name == path, "temporary file leaked") end
io.open, os.rename, os.remove = original_open, original_rename, original_remove
print("Lua recency: passed (MRU, reload, pin priority, repeated switches, cancellation, stale sessions, save failure)")
