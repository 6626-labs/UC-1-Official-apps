## Like plot, with a logarithmic axis.
function loglog (varargin)
  plot (varargin{:});
  if (any (strcmp ("both", {"xscale", "both"}))) __mdfig__ ("set", "xscale", "log"); endif
  if (any (strcmp ("both", {"yscale", "both"}))) __mdfig__ ("set", "yscale", "log"); endif
  __mdfig__ ("emit");
endfunction
