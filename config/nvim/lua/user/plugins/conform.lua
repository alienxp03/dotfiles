-- formatter
-- Set NVIM_AUTOFORMAT=false in your shell env to disable autoformat by default
local autoformat_enabled = vim.env.NVIM_AUTOFORMAT ~= "false"

return {
  "stevearc/conform.nvim",
  event = { "BufReadPre", "BufNewFile" },
  config = function()
    local conform = require("conform")

    -- Initialize global autoformat state from env (unless already set)
    if vim.g.disable_autoformat == nil then
      vim.g.disable_autoformat = not autoformat_enabled
    end

    conform.setup({
      formatters_by_ft = {
        javascript = { "prettier" },
        typescript = { "prettier" },
        javascriptreact = { "prettier" },
        typescriptreact = { "prettier" },
        html = { "prettier" },
        json = { "prettier" },
        yaml = { "prettier_yaml" },
        markdown = { "prettier" },
        lua = { "stylua" },
        toml = { "taplo" },
        ruby = { "rubocop" },
        eruby = { "htmlbeautifier" },
        hcl = { "terraform_fmt" },
        ["_"] = { "trim_whitespace" },
        go = { "gofmt", "goimports" },
      },

      formatters = {
        prettier_yaml = {
          inherit = "prettier",
          append_args = { "--print-width", "120" },
        },
      },

      format_after_save = function(bufnr)
        -- Disable with a global or buffer-local variable
        if vim.g.disable_autoformat or vim.b[bufnr].disable_autoformat then
          return
        end
        return { timeout_ms = 500, lsp_format = "fallback" }
      end,
    })

    vim.api.nvim_create_user_command("AddMissingImports", function()
      vim.lsp.buf.code_action({
        context = { only = { "source.addMissingImports" }, diagnostics = {} },
        apply = true,
      })
    end, { desc = "Add missing imports using the attached LSP" })

    vim.api.nvim_create_user_command("FormatDisable", function(args)
      if args.bang then
        -- FormatDisable! will disable formatting just for this buffer
        vim.b.disable_autoformat = true
      else
        vim.g.disable_autoformat = true
      end
    end, {
      desc = "Disable autoformat-on-save",
      bang = true,
    })
    vim.api.nvim_create_user_command("FormatEnable", function()
      vim.b.disable_autoformat = false
      vim.g.disable_autoformat = false
    end, {
      desc = "Re-enable autoformat-on-save",
    })
  end,
}
