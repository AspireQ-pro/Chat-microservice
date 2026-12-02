import { Box, keyframes } from '@mui/material'

const bounce = keyframes`
  0%, 80%, 100% { transform: translateY(0); opacity: 0.4; }
  40%            { transform: translateY(-8px); opacity: 1; }
`

/**
 * Three bouncing dots loader.
 *
 * Props:
 *   color  — dot color          (default: '#fff')
 *   size   — dot diameter in px (default: 7)
 *   gap    — gap between dots   (default: 5)
 */
const DotLoader = ({ color = '#fff', size = 7, gap = 5 }) => (
  <Box sx={{ display: 'flex', alignItems: 'center', gap: `${gap}px` }}>
    {[0, 1, 2].map((i) => (
      <Box
        key={i}
        sx={{
          width:  size,
          height: size,
          borderRadius: '50%',
          bgcolor: color,
          animation: `${bounce} 1.2s ease-in-out infinite`,
          animationDelay: `${i * 0.2}s`,
        }}
      />
    ))}
  </Box>
)

export default DotLoader
