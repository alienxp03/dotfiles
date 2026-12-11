-- plugins that doesn't require any configuration
return {
  { "tpope/vim-fugitive", cmd = { "Git", "G" } }, -- Git related plugins
  { "tpope/vim-rhubarb", event = "VeryLazy" },
  { "tpope/vim-surround", event = "VeryLazy" }, -- Change surrounding words
  { "tpope/vim-sleuth", event = "VeryLazy" }, -- Detect tabstop and shiftwidth automatically
  { "vim-ruby/vim-ruby", ft = "ruby" },
  { "slim-template/vim-slim", ft = "slim" }, -- Rails slim
  { "wakatime/vim-wakatime", event = "VeryLazy" }, -- Wakatime
  {
    "folke/lazydev.nvim",
    ft = "lua",
    opts = {
      library = {
        { path = "${3rd}/luv/library", words = { "vim%.uv" } },
      },
    },
  }, -- Neovim development
  { "tpope/vim-endwise", event = "InsertEnter" },
  {
    "nvim-tree/nvim-web-devicons",
    lazy = true,
  },
}
