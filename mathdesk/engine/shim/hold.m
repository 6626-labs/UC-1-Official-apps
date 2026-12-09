## hold on keeps what is drawn; hold off starts afresh; hold toggles.
function hold (mode)
  if (nargin == 0) mode = "toggle"; endif
  __mdfig__ ("hold", lower (mode));
endfunction
